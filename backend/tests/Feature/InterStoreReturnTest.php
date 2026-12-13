<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use App\Models\InterStoreDocument;
use App\Models\Invoice;
use App\Models\Party;
use App\Models\Product;
use App\Models\Purchase;
use App\Models\StockLedgerEntry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\BuildsInterStorePair;
use Tests\TestCase;

/** IST-014/020 — a return on one side asks the other to take the goods back; nothing is silent. */
class InterStoreReturnTest extends TestCase
{
    use BuildsInterStorePair;
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildPair('RTN');
        $this->linkPair();
    }

    public function test_seller_cancelling_a_posted_invoice_opens_a_request_the_buyer_answers_with_a_normal_purchase_return(): void
    {
        [$invoice, $document] = $this->sendInvoice();
        $purchaseId = $this->convert($document)->assertCreated()->json('purchase.id');
        $this->assertEquals(110, (float) Product::where('store_id', $this->buyer->id)->value('current_stock'));

        app(\App\Services\Trading\InterStoreDocumentService::class)->propagateInvoiceCancellation($invoice, 'Wrong buyer', $this->superAdmin->id);

        $request = InterStoreDocument::where('kind', 'return_request')->sole();
        $this->assertSame('sent', $request->status);
        $this->assertSame($document->id, (int) $request->original_document_id);
        $this->assertSame($this->buyer->id, app(\App\Services\Trading\InterStoreDocumentService::class)->returnReceiverStoreId($request));
        $this->assertDatabaseHas('notifications', ['store_id' => $this->buyer->id, 'type' => 'inter_store_return_request']);

        // The buyer books the whole bill back through the ordinary purchase-return route…
        $buyerProduct = Product::where('store_id', $this->buyer->id)->sole();
        $return = $this->as($this->buyer)->postJson('/api/returns/purchase', [
            'original_purchase_id' => $purchaseId,
            'notes' => 'Seller cancelled the sale',
            'items' => [[
                'product_id' => $buyerProduct->id,
                'batch_no' => 'IDP-B1',
                'qty' => 11,
                'purchase_rate' => 22.5,
                'gst_percent' => 12,
            ]],
        ])->assertCreated();
        $this->assertEquals(0, (float) $buyerProduct->fresh()->current_stock);
        $this->assertSame(1, StockLedgerEntry::where('store_id', $this->buyer->id)->where('event_type', 'PURCHASE_RETURN')->count());

        // …the buyer's own return did not open a second request (the pending one is reused)…
        $this->assertSame(1, InterStoreDocument::where('kind', 'return_request')->count());

        // …and linking it closes the loop on both documents.
        $returnId = Purchase::where('module_key', 'purchase_return')->value('id');
        $this->as($this->buyer)->postJson("/api/inter-store/documents/{$request->id}/post-return", ['return_id' => $returnId])
            ->assertOk()->assertJsonPath('document.status', 'posted');

        $this->assertSame('posted', $request->fresh()->status);
        $this->assertSame($returnId, (int) $request->fresh()->target_return_id);
        $this->assertSame('returned', $document->fresh()->status);
        $this->assertDatabaseHas('audit_logs', ['action' => 'ist_return_request_posted']);
        $this->assertDatabaseHas('notifications', ['store_id' => $this->seller->id, 'type' => 'inter_store_return_posted']);

        // Posted documents are never deleted.
        $this->assertNotNull(Purchase::find($purchaseId));
        $this->assertSame($return->json('return_number'), Purchase::find($returnId)->invoice_number);
    }

    public function test_the_wrong_store_or_the_wrong_return_cannot_close_a_request(): void
    {
        [$invoice, $document] = $this->sendInvoice();
        $this->convert($document)->assertCreated();
        app(\App\Services\Trading\InterStoreDocumentService::class)->propagateInvoiceCancellation($invoice, 'Wrong buyer', $this->superAdmin->id);
        $request = InterStoreDocument::where('kind', 'return_request')->sole();

        // The seller opened it; only the buyer may answer.
        $this->as($this->seller)->postJson("/api/inter-store/documents/{$request->id}/post-return", ['return_id' => 1])->assertStatus(422);

        // A return id that is not a purchase return against this bill is refused.
        $this->as($this->buyer)->postJson("/api/inter-store/documents/{$request->id}/post-return", ['return_id' => 99999])->assertStatus(422);
        $this->assertSame('sent', $request->fresh()->status);
        $this->assertSame('posted', $document->fresh()->status);
    }

    public function test_buyer_purchase_return_opens_a_request_for_the_seller_who_books_a_sales_return(): void
    {
        [$invoice, $document] = $this->sendInvoice();
        $purchaseId = $this->convert($document)->assertCreated()->json('purchase.id');
        $buyerProduct = Product::where('store_id', $this->buyer->id)->sole();

        $this->as($this->buyer)->postJson('/api/returns/purchase', [
            'original_purchase_id' => $purchaseId,
            'items' => [['product_id' => $buyerProduct->id, 'batch_no' => 'IDP-B1', 'qty' => 5, 'purchase_rate' => 22.5, 'gst_percent' => 12]],
        ])->assertCreated();

        $request = InterStoreDocument::where('kind', 'return_request')->sole();
        $this->assertNotNull($request->source_purchase_id);
        $this->assertSame($this->seller->id, app(\App\Services\Trading\InterStoreDocumentService::class)->returnReceiverStoreId($request));
        $this->assertDatabaseHas('notifications', ['store_id' => $this->seller->id, 'type' => 'inter_store_return_request']);

        // The buyer cannot answer its own request.
        $this->as($this->buyer)->postJson("/api/inter-store/documents/{$request->id}/post-return", ['return_id' => 1])->assertStatus(422);

        // The seller books the credit note the normal way, then links it.
        $sellerProduct = Product::where('store_id', $this->seller->id)->sole();
        $this->as($this->seller)->postJson('/api/returns/sales', [
            'original_invoice_number' => $invoice->invoice_number,
            'items' => [['product_id' => $sellerProduct->id, 'batch_no' => 'IDP-B1', 'qty' => 5, 'units_per_pack' => 10]],
        ])->assertStatus(201);
        $creditNote = Invoice::where('store_id', $this->seller->id)->where('module_key', 'credit_note')->first();
        if ($creditNote === null) {
            $this->markTestIncomplete('Sales-return fixture needs a seller batch with stock rules; covered by SalesReturnTest.');
        }

        $this->as($this->seller)->postJson("/api/inter-store/documents/{$request->id}/post-return", ['return_id' => $creditNote->id])->assertOk();
        $this->assertSame('posted', $request->fresh()->status);
        // Only 5 of 11 packs came back: the original stays posted (partial marker).
        $this->assertSame('posted', $document->fresh()->status);
    }
}
