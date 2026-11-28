<?php

namespace Tests\Feature;

use App\Models\Counter;
use App\Models\Invoice;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * The till reads its reports from its own book, and the list endpoint is how a
 * counter's book learns what another counter or the panel wrote. Two things had to
 * be true for that: the list had to carry each bill's income ledgers, and it had to
 * be able to answer "only what moved since my last beat".
 */
class InvoiceListPullTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Product $product;
    private ProductBatch $batch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Pull List Store',
            'code' => 'PULLLIST',
            'tax_mode' => 'exclusive',
            'gst_type' => 'regular',
            'state_code' => '32',
            'is_active' => true,
        ]);

        Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Billing Counter 01',
            'status' => 'active',
            'device_uuid' => 'uuid_pulllist_c01',
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Pull Tablets',
            'barcode' => '890000000101',
            'current_stock' => 100,
            'mrp' => 150.00,
            'sel_rate' => 100.00,
            'gst_percent' => 12.00,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'BCH-PULL-1',
            'expiry_date' => '2027-12-31',
            'stock_qty' => 100,
            'mrp' => 150.00,
            'selling_rate' => 100.00,
        ]);
    }

    private function sell(array $overrides = [])
    {
        return $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/invoices', array_merge([
                'counter_code' => 'C01',
                'customer_name' => 'Walk-in Customer',
                'payment_mode' => 'Cash',
                'items' => [[
                    'product_id' => $this->product->id,
                    'batch_id' => $this->batch->id,
                    'qty' => 1,
                    'units_per_pack' => 1,
                    'unit_price' => 100.00,
                    'gst_percent' => 12.00,
                ]],
            ], $overrides));
    }

    private function listBills(string $query = '')
    {
        return $this->withHeader('X-Store-Id', $this->store->id)
            ->getJson('/api/invoices?store_id=' . $this->store->id . $query);
    }

    public function test_the_bill_list_carries_each_bills_income_ledgers(): void
    {
        $this->sell([
            'charges' => [[
                'external_id' => 'chg_courier_1',
                'head_code' => 'COURIER',
                'amount' => 100,
                'gst_percent' => 18,
            ]],
        ])->assertStatus(201);

        $res = $this->listBills()->assertOk();

        $row = $res->json('data.0');
        $this->assertSame('invoice', $row['module_key']);
        $this->assertCount(1, $row['charges']);

        $charge = $row['charges'][0];
        $this->assertSame('COURIER', $charge['head_code']);
        $this->assertEqualsWithDelta(118.0, (float) $charge['total_amount'], 0.01);
        $this->assertCount(1, $charge['allocations']);
        $this->assertSame(
            (int) $row['items'][0]['id'],
            (int) $charge['allocations'][0]['invoice_item_id']
        );
    }

    public function test_updated_since_answers_only_what_moved_and_in_movement_order(): void
    {
        $first = $this->sell()->assertStatus(201);
        $second = $this->sell()->assertStatus(201);
        $firstId = $first->json('invoice.id');
        $secondId = $second->json('invoice.id');

        Invoice::where('id', $firstId)->update(['updated_at' => '2026-11-20 10:00:00']);
        Invoice::where('id', $secondId)->update(['updated_at' => '2026-11-27 10:00:00']);

        // Only the bill the store touched after the watermark comes back.
        $recent = $this->listBills('&updated_since=' . urlencode('2026-11-25T00:00:00Z'))
            ->assertOk();
        $this->assertSame([$secondId], collect($recent->json('data'))->pluck('id')->all());

        // An older watermark catches both, oldest movement first, so a poller pages
        // forward without re-reading the same page every beat.
        $all = $this->listBills('&updated_since=' . urlencode('2026-01-01T00:00:00Z'))
            ->assertOk();
        $this->assertSame(
            [$firstId, $secondId],
            collect($all->json('data'))->pluck('id')->all()
        );

        // Without a watermark the endpoint keeps its newest-first order.
        $newestFirst = $this->listBills()->assertOk();
        $this->assertSame($secondId, $newestFirst->json('data.0.id'));
    }
}