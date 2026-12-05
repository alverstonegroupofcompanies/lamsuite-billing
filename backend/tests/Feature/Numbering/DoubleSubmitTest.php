<?php

namespace Tests\Feature\Numbering;

use App\Models\GstLockPeriod;
use App\Models\Invoice;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Models\SyncIdempotencyKey;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * T2.4 / T2.7: one command id files one bill. A double click, a second tab or a
 * retry after a lost response meets the same document and the same number; a
 * different cart under a key that already saved is refused, never filed twice.
 */
class DoubleSubmitTest extends TestCase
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
            'name' => 'Replay Store',
            'code' => 'RP-01',
            'is_active' => true,
        ]);

        [$this->product, $this->batch] = $this->stockedProduct($this->store);
    }

    /** @return array{0: Product, 1: ProductBatch} */
    private function stockedProduct(Store $store): array
    {
        $product = Product::create([
            'store_id' => $store->id,
            'name' => 'Replay Syrup ' . uniqid(),
            'current_stock' => 10,
            'mrp' => 20.00,
            'sel_rate' => 18.00,
            'gst_percent' => 12.00,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);

        $batch = ProductBatch::create([
            'store_id' => $store->id,
            'product_id' => $product->id,
            'batch_no' => 'RPL-' . uniqid(),
            'expiry_date' => '2027-12-31',
            'stock_qty' => 10,
            'mrp' => 20.00,
            'selling_rate' => 18.00,
        ]);

        return [$product, $batch];
    }

    /** @return array<string, mixed> */
    private function cart(int $qty = 1, ?string $invoiceDate = null): array
    {
        return [
            'counter_code' => 'C01',
            'customer_name' => 'Walk-in Customer',
            'payment_mode' => 'Cash',
            'invoice_date' => $invoiceDate,
            'items' => [[
                'product_id' => $this->product->id,
                'batch_id' => $this->batch->id,
                'qty' => $qty,
                'unit_price' => 18.00,
                'gst_percent' => 12.00,
            ]],
        ];
    }

    private function bill(Store $store, string $key, array $body): TestResponse
    {
        return $this->withHeader('X-Store-Id', (string) $store->id)
            ->withHeader('X-Idempotency-Key', $key)
            ->postJson('/api/invoices', $body);
    }

    public function test_a_double_click_files_one_bill_and_replays_its_number(): void
    {
        $first = $this->bill($this->store, 'double-click-1', $this->cart());
        $first->assertStatus(201);

        $second = $this->bill($this->store, 'double-click-1', $this->cart());
        $second->assertStatus(200)->assertJsonPath('is_idempotent_replay', true);

        $this->assertSame(1, Invoice::count());
        $this->assertSame($first->json('invoice.id'), $second->json('invoice.id'));
        $this->assertSame($first->json('invoice.invoice_number'), $second->json('invoice.invoice_number'));
        $this->assertMatchesRegularExpression('#^INV/\d{4}-\d{2}/0001$#', $first->json('invoice.invoice_number'));
        $this->assertEquals(9.0, (float) $this->batch->fresh()->stock_qty);

        $row = SyncIdempotencyKey::where('store_id', $this->store->id)
            ->where('idempotency_key', 'double-click-1')
            ->firstOrFail();
        $this->assertSame('saved', $row->outcome);
        $this->assertSame('invoices', $row->document_table);
        $this->assertSame($first->json('invoice.invoice_number'), $row->document_number);
    }

    public function test_the_same_key_with_a_changed_cart_is_a_conflict(): void
    {
        $this->bill($this->store, 'changed-cart', $this->cart())->assertStatus(201);

        $this->bill($this->store, 'changed-cart', $this->cart(2))
            ->assertStatus(409)
            ->assertJsonPath('error', 'IDEMPOTENCY_KEY_REUSED');

        $this->assertSame(1, Invoice::count());
        $this->assertEquals(9.0, (float) $this->batch->fresh()->stock_qty);
    }

    public function test_a_refused_bill_leaves_the_key_free_for_the_corrected_command(): void
    {
        GstLockPeriod::create([
            'store_id' => $this->store->id,
            'period_month' => '2026-10',
            'is_locked' => true,
        ]);

        $this->bill($this->store, 'fix-and-retry', $this->cart(1, '2026-10-15'))
            ->assertStatus(422);
        $this->assertSame(0, Invoice::count());

        $fixed = $this->bill($this->store, 'fix-and-retry', $this->cart(1, '2026-11-05'));
        $fixed->assertStatus(201);
        $this->assertMatchesRegularExpression('#^INV/\d{4}-\d{2}/0001$#', $fixed->json('invoice.invoice_number'));
        $this->assertSame(1, Invoice::count());
    }

    public function test_the_same_key_at_another_store_is_another_bill(): void
    {
        $this->bill($this->store, 'store-slot', $this->cart())->assertStatus(201);

        $other = Store::create([
            'name' => 'Replay Store Two',
            'code' => 'RP-02',
            'is_active' => true,
        ]);
        [$product, $batch] = $this->stockedProduct($other);

        $this->withHeader('X-Store-Id', (string) $other->id)
            ->withHeader('X-Idempotency-Key', 'store-slot')
            ->postJson('/api/invoices', [
                'counter_code' => 'C01',
                'customer_name' => 'Walk-in Customer',
                'payment_mode' => 'Cash',
                'items' => [[
                    'product_id' => $product->id,
                    'batch_id' => $batch->id,
                    'qty' => 1,
                    'unit_price' => 18.00,
                    'gst_percent' => 12.00,
                ]],
            ])
            ->assertStatus(201);

        $this->assertSame(1, Invoice::where('store_id', $this->store->id)->count());
        $this->assertSame(1, Invoice::where('store_id', $other->id)->count());
        $this->assertSame(2, SyncIdempotencyKey::count());
    }
}
