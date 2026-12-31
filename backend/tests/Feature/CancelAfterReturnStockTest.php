<?php

namespace Tests\Feature;

use App\Models\Invoice;
use App\Models\InvoiceItem;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Services\Sales\InvoiceApprovalService;
use App\Services\Sales\InvoiceCancellationService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/** Units a credit note already brought back must not come back again when the bill is voided. */
class CancelAfterReturnStockTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Product $product;
    private ProductBatch $batch;
    private Invoice $bill;

    protected function setUp(): void
    {
        parent::setUp();
        // The approval grant has its own tests; these are about the shelf.
        $this->mock(InvoiceApprovalService::class)->shouldReceive('consume')->andReturn(new \App\Models\InvoiceApproval());

        $this->store = Store::create(['name' => 'Return Pharmacy', 'code' => 'RTN01', 'is_active' => true]);
        $this->product = Product::create([
            'store_id' => $this->store->id, 'name' => 'Dolo', 'current_stock' => 120, 'mrp' => 2, 'sel_rate' => 2,
        ]);
        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id, 'product_id' => $this->product->id,
            'batch_no' => 'B1', 'stock_qty' => 120, 'expiry_date' => '2028-12-31', 'mrp' => 2, 'sel_rate' => 2,
        ]);

        // 150 on the shelf, 30 sold.
        $this->bill = $this->document('invoice', 'INV-1', 30);
    }

    private function document(string $module, string $number, float $qty, ?Invoice $against = null): Invoice
    {
        $doc = Invoice::create([
            'store_id' => $this->store->id, 'module_key' => $module, 'invoice_number' => $number,
            'invoice_date' => now()->toDateString(), 'grand_total' => $qty * 2, 'status' => 'issued',
            'original_invoice_id' => $against?->id, 'original_invoice_number' => $against?->invoice_number,
        ]);
        InvoiceItem::create([
            'invoice_id' => $doc->id, 'product_id' => $this->product->id, 'product_name' => 'Dolo',
            'batch_no' => 'B1', 'qty' => $qty, 'units_per_pack' => 1, 'rate' => 2, 'total_amount' => $qty * 2,
        ]);

        return $doc;
    }

    private function returnUnits(float $qty): Invoice
    {
        $note = $this->document('credit_note', 'SRN-1', $qty, $this->bill);
        $this->batch->increment('stock_qty', $qty);
        $this->product->increment('current_stock', $qty);

        return $note;
    }

    private function cancel(Invoice $doc): void
    {
        app(InvoiceCancellationService::class)->cancel($doc->fresh(), 'test cancel');
    }

    private function assertShelf(float $units): void
    {
        $this->assertEquals($units, (float) $this->batch->fresh()->stock_qty);
        $this->assertEquals($units, (float) $this->product->fresh()->current_stock);
    }

    public function test_cancelling_a_part_returned_bill_restores_only_what_is_still_out(): void
    {
        $this->returnUnits(15);
        $this->assertShelf(135);

        $this->cancel($this->bill);

        $this->assertShelf(150);
    }

    public function test_cancelling_the_note_of_a_cancelled_bill_moves_no_stock(): void
    {
        $note = $this->returnUnits(15);
        $this->cancel($this->bill);

        $this->cancel($note);

        $this->assertShelf(150);
    }

    public function test_cancelling_the_note_first_then_the_bill_still_lands_on_the_opening_stock(): void
    {
        $note = $this->returnUnits(15);
        $this->cancel($note);
        $this->assertShelf(120);

        $this->cancel($this->bill);

        $this->assertShelf(150);
    }

    public function test_the_panels_cancel_counts_returns_the_same_way(): void
    {
        $this->returnUnits(15);
        $admin = \App\Models\User::create([
            'store_id' => $this->store->id, 'name' => 'Admin', 'email' => 'admin@rtn.in',
            'password' => bcrypt('secret-pass'), 'role' => 'super_admin', 'is_active' => true,
        ]);

        $this->actingAs($admin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->postJson("/api/admin/invoices/{$this->bill->id}/cancel", ['reason' => 'Billed in error'])
            ->assertOk();

        $this->assertShelf(150);
    }
}
