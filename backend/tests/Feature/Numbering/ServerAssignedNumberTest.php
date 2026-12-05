<?php

namespace Tests\Feature\Numbering;

use App\Models\Invoice;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T2.6 / DOC-001: the number in the reply is the number in the book, and the
 * registry points at the bill it numbered.
 */
class ServerAssignedNumberTest extends TestCase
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
            'name' => 'Server Number Store',
            'code' => 'SVR-01',
            'tax_mode' => 'exclusive',
            'gst_type' => 'regular',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Server Number Tablet',
            'barcode' => '890000000951',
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
            'batch_no' => 'SN-1',
            'expiry_date' => '2027-12-31',
            'stock_qty' => 20,
            'mrp' => 60.00,
            'selling_rate' => 50.00,
        ]);
    }

    public function test_the_reply_number_is_the_book_number_and_the_registry_points_at_the_bill(): void
    {
        $res = $this->withHeader('X-Store-Id', $this->store->id)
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

        $replyNumber = $res->json('invoice.invoice_number');
        $invoice = Invoice::firstOrFail();

        $this->assertSame($invoice->invoice_number, $replyNumber);

        $registry = DB::table('document_numbers')
            ->where('store_id', $this->store->id)
            ->where('doc_type', 'sales_invoice')
            ->where('serial', 1)
            ->first();

        $this->assertNotNull($registry);
        $this->assertSame('issued', $registry->status);
        $this->assertSame($replyNumber, $registry->number);
        $this->assertSame('invoices', $registry->document_table);
        $this->assertSame($invoice->id, (int) $registry->document_id);
    }

    public function test_a_failed_bill_consumes_no_number(): void
    {
        // A line that names another store's product is refused inside the
        // transaction, after the allocator has already reserved the serial.
        $other = Store::create([
            'name' => 'Other Store',
            'code' => 'OTH-01',
            'state_code' => '32',
            'is_active' => true,
        ]);
        $foreign = Product::create([
            'store_id' => $other->id,
            'name' => 'Foreign Tablet',
            'mrp' => 60.00,
            'sel_rate' => 50.00,
            'gst_percent' => 12.00,
            'is_active' => true,
        ]);

        $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/invoices', [
                'counter_code' => 'C01',
                'customer_name' => 'Walk-in Customer',
                'payment_mode' => 'Cash',
                'items' => [[
                    'product_id' => $foreign->id,
                    'qty' => 1,
                    'unit_price' => 50.00,
                    'gst_percent' => 12.00,
                ]],
            ])->assertStatus(422);

        $this->assertSame(0, Invoice::count());
        $this->assertSame(0, DB::table('document_numbers')->where('store_id', $this->store->id)->count());

        $next = DB::table('document_sequences')
            ->where('store_id', $this->store->id)
            ->where('doc_type', 'sales_invoice')
            ->value('next_number');

        $this->assertTrue($next === null || (int) $next === 1, 'a rolled-back reservation must return the serial');

        // The first real bill still takes 0001.
        $res = $this->withHeader('X-Store-Id', $this->store->id)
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

        $this->assertStringEndsWith('/000001', (string) $res->json('invoice.invoice_number'));
    }
}
