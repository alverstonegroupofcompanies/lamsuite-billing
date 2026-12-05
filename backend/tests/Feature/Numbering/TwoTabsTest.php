<?php

namespace Tests\Feature\Numbering;

use App\Models\Invoice;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Models\SyncIdempotencyKey;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T2.7: the same command id finalized twice — a second tab, a double click, a
 * retry after a lost response — meets the one bill it already made. Even when
 * the second serialization orders its fields differently.
 */
class TwoTabsTest extends TestCase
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
            'name' => 'Tabs Store',
            'code' => 'TAB-01',
            'is_active' => true,
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Tabs Syrup',
            'current_stock' => 10,
            'mrp' => 20.00,
            'sel_rate' => 18.00,
            'gst_percent' => 12.00,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'TAB-1',
            'expiry_date' => '2027-12-31',
            'stock_qty' => 10,
            'mrp' => 20.00,
            'selling_rate' => 18.00,
        ]);
    }

    private function finalize(string $key, array $body)
    {
        return $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->withHeader('X-Idempotency-Key', $key)
            ->postJson('/api/invoices', $body);
    }

    public function test_the_second_tab_meets_the_first_tabs_bill(): void
    {
        $line = [
            'product_id' => $this->product->id,
            'batch_id' => $this->batch->id,
            'qty' => 1,
            'unit_price' => 18.00,
            'gst_percent' => 12.00,
        ];

        $first = $this->finalize('tab-command-1', [
            'counter_code' => 'C01',
            'customer_name' => 'Walk-in Customer',
            'payment_mode' => 'Cash',
            'items' => [$line],
        ]);
        $first->assertStatus(201);

        // The same command, serialized by another code path with a different
        // field order: still the same request.
        $second = $this->finalize('tab-command-1', [
            'items' => [$line],
            'payment_mode' => 'Cash',
            'customer_name' => 'Walk-in Customer',
            'counter_code' => 'C01',
        ]);

        $second->assertStatus(200)->assertJsonPath('is_idempotent_replay', true);
        $this->assertSame($first->json('invoice.id'), $second->json('invoice.id'));
        $this->assertSame($first->json('invoice.invoice_number'), $second->json('invoice.invoice_number'));

        $this->assertSame(1, Invoice::count());
        $this->assertSame(1, SyncIdempotencyKey::count());
        $this->assertEquals(9.0, (float) $this->batch->fresh()->stock_qty);
    }

    public function test_two_tabs_finalizing_unrelated_carts_get_their_own_bills(): void
    {
        $line = [
            'product_id' => $this->product->id,
            'batch_id' => $this->batch->id,
            'qty' => 1,
            'unit_price' => 18.00,
            'gst_percent' => 12.00,
        ];

        $one = $this->finalize('tab-a', [
            'counter_code' => 'C01', 'customer_name' => 'Walk-in Customer',
            'payment_mode' => 'Cash', 'items' => [$line],
        ]);
        $two = $this->finalize('tab-b', [
            'counter_code' => 'C01', 'customer_name' => 'Walk-in Customer',
            'payment_mode' => 'Cash', 'items' => [$line],
        ]);

        $one->assertStatus(201);
        $two->assertStatus(201);
        $this->assertNotSame($one->json('invoice.id'), $two->json('invoice.id'));
        $this->assertSame(2, Invoice::count());
        $this->assertEquals(8.0, (float) $this->batch->fresh()->stock_qty);
    }
}
