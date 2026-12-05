<?php

namespace Tests\Feature\Numbering;

use App\Models\Invoice;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T2.6 / DOC-001: the till's own number is never adopted. The reply is the
 * canonical document the server saved — its number, its stock effect — in the
 * same call that commits it.
 */
class CanonicalReplyTest extends TestCase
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
            'name' => 'Canonical Store',
            'code' => 'CAN-01',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Canonical Capsule',
            'current_stock' => 20,
            'mrp' => 60.00,
            'sel_rate' => 50.00,
            'gst_percent' => 12.00,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'CAN-1',
            'expiry_date' => '2027-12-31',
            'stock_qty' => 20,
            'mrp' => 60.00,
            'selling_rate' => 50.00,
        ]);
    }

    public function test_the_clients_number_is_ignored_and_the_reply_carries_the_stock_effect(): void
    {
        $res = $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->postJson('/api/invoices', [
                'counter_code' => 'C01',
                'invoice_number' => 'TILL/FAKE/0009',
                'customer_name' => 'Walk-in Customer',
                'payment_mode' => 'Cash',
                'items' => [[
                    'product_id' => $this->product->id,
                    'batch_id' => $this->batch->id,
                    'qty' => 2,
                    'unit_price' => 50.00,
                    'gst_percent' => 12.00,
                ]],
            ])->assertStatus(201);

        $number = (string) $res->json('invoice.invoice_number');
        $this->assertMatchesRegularExpression('#^INV/\d{4}-\d{2}/0001$#', $number);
        $this->assertNotSame('TILL/FAKE/0009', $number);

        $invoice = Invoice::firstOrFail();
        $this->assertSame($number, $invoice->invoice_number);

        // The reply states what the bill did to the shelf, and the shelf agrees.
        $this->assertEquals(18.0, (float) $this->batch->fresh()->stock_qty);
        $this->assertEquals(18.0, (float) $this->product->fresh()->current_stock);
        $this->assertDatabaseHas('sync_events', [
            'store_id' => $this->store->id,
            'entity_type' => 'stock_event',
            'entity_id' => (string) $this->batch->id,
        ]);
    }

    public function test_a_client_number_never_reaches_the_next_bill(): void
    {
        $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->postJson('/api/invoices', [
                'counter_code' => 'C01',
                'invoice_number' => 'INV/2026-27/0042',
                'customer_name' => 'Walk-in Customer',
                'payment_mode' => 'Cash',
                'items' => [[
                    'product_id' => $this->product->id,
                    'batch_id' => $this->batch->id,
                    'qty' => 1,
                    'unit_price' => 50.00,
                    'gst_percent' => 12.00,
                ]],
            ])->assertStatus(201)->assertJsonPath('invoice.invoice_number', fn ($n) => str_ends_with($n, '/0001'));

        $second = $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->postJson('/api/invoices', [
                'counter_code' => 'C01',
                'customer_name' => 'Walk-in Customer',
                'payment_mode' => 'Cash',
                'items' => [[
                    'product_id' => $this->product->id,
                    'batch_id' => $this->batch->id,
                    'qty' => 1,
                    'unit_price' => 50.00,
                    'gst_percent' => 12.00,
                ]],
            ])->assertStatus(201);

        $this->assertStringEndsWith('/0002', (string) $second->json('invoice.invoice_number'));
        $this->assertSame(0, Invoice::where('invoice_number', 'INV/2026-27/0042')->count());
    }
}
