<?php

namespace Tests\Feature;

use App\Models\InterStoreDocument;
use App\Models\Invoice;
use App\Models\InvoiceItem;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Purchase;
use App\Models\StockLedgerEntry;
use App\Models\Store;
use App\Models\StoreTradingLink;
use App\Models\User;
use App\Services\Trading\StoreTradingLinkService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * IST-009/010/011/013 — the buyer's decision and the one posting path:
 * paisa-exact totals in both tax modes, partial acceptance, the mismatch
 * reason gate, and a conversion that can never post twice.
 */
class InterStoreDecidePostTest extends TestCase
{
    use RefreshDatabase;

    private Store $seller;
    private Store $buyer;
    private User $superAdmin;

    protected function setUp(): void
    {
        parent::setUp();

        $this->seller = Store::create(['name' => 'Seller Store', 'code' => 'IDP-S', 'state_code' => '32', 'gstin' => '32AAACS1111A1Z5', 'is_active' => true]);
        $this->buyer = Store::create(['name' => 'Buyer Store', 'code' => 'IDP-B', 'state_code' => '32', 'gstin' => '32AAACB2222B1Z6', 'is_active' => true]);

        $this->superAdmin = User::create([
            'name' => 'Super Admin',
            'email' => 'super@idp.in',
            'password' => bcrypt('password123'),
            'role' => 'super_admin',
            'store_id' => null,
        ]);
    }

    private function link(array $settings = []): StoreTradingLink
    {
        return app(StoreTradingLinkService::class)->link($this->seller->id, $this->buyer->id, $settings, $this->superAdmin);
    }

    private function product(Store $store, int $upp = 10): Product
    {
        return Product::create([
            'store_id' => $store->id,
            'name' => 'QA Paracetamol 650mg',
            'barcode' => '8901000000011',
            'hsn_sac_code' => '30049099',
            'mrp' => 30,
            'sel_rate' => 25,
            'gst_percent' => 12,
            'units_per_pack' => $upp,
            'current_stock' => $store->id === $this->seller->id ? 500 : 0,
        ]);
    }

    /** 10 packs + 1 free of 10, ₹25 less 10% = ₹225 taxable, 12% GST = ₹27, ₹252 total. */
    private function sentDocument(int $buyerUpp = 10, array $invoiceOverrides = []): InterStoreDocument
    {
        $sellerProduct = $this->product($this->seller);
        $this->product($this->buyer, $buyerUpp);

        $invoice = Invoice::create(array_merge([
            'store_id' => $this->seller->id,
            'invoice_number' => 'INV-IDP-1',
            'invoice_date' => '2026-12-12',
            'module_key' => 'billing',
            'status' => 'issued',
            'subtotal' => 250,
            'taxable_subtotal' => 225,
            'tax_total' => 27,
            'cgst_total' => 13.5,
            'sgst_total' => 13.5,
            'grand_total' => 252,
            'payment_mode' => 'Credit',
            'payment_status' => 'unpaid',
        ], $invoiceOverrides));

        InvoiceItem::create([
            'invoice_id' => $invoice->id,
            'product_id' => $sellerProduct->id,
            'product_name' => $sellerProduct->name,
            'batch_no' => 'IDP-B1',
            'expiry_date' => '2029-06-30',
            'qty' => 10,
            'free_qty' => 1,
            'units_per_pack' => 10,
            'unit_price' => 25,
            'mrp' => 30,
            'discount_percent' => 10,
            'taxable_amount' => 225,
            'gst_percent' => 12,
            'cgst_amount' => 13.5,
            'sgst_amount' => 13.5,
            'tax_amount' => 27,
            'total_amount' => 252,
        ]);

        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->seller->id])
            ->postJson("/api/invoices/{$invoice->id}/send-to-store", ['to_store_id' => $this->buyer->id])
            ->assertCreated();

        return InterStoreDocument::sole();
    }

    private function asBuyer(): static
    {
        return $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->buyer->id]);
    }

    private function decide(InterStoreDocument $document, array $body): \Illuminate\Testing\TestResponse
    {
        return $this->asBuyer()->postJson("/api/inter-store/documents/{$document->id}/decide", $body);
    }

    private function payload(InterStoreDocument $document): array
    {
        return $this->asBuyer()
            ->getJson("/api/inter-store/documents/{$document->id}/purchase-payload")
            ->assertOk()
            ->json();
    }

    private function postPurchase(InterStoreDocument $document, array $payload, array $overrides = []): \Illuminate\Testing\TestResponse
    {
        $link = $document->link;
        $lines = array_map(fn ($line) => [
            'product_id' => $line['product_id'],
            'product_name' => $line['product_name'],
            'hsn_code' => $line['hsn_code'],
            'batch_no' => $line['batch_no'],
            'expiry_date' => $line['expiry_date'],
            'pack_qty' => $line['pack_qty'],
            'loose_qty' => $line['loose_qty'],
            'free_qty' => $line['free_qty'],
            'free_loose_qty' => $line['free_loose_qty'],
            'units_per_pack' => $line['units_per_pack'],
            'purchase_rate' => $line['purchase_rate'],
            'mrp' => $line['mrp'],
            'selling_rate' => $line['selling_rate'],
            'gst_percent' => $line['gst_percent'],
            'discount_type' => $line['discount_type'],
            'discount_percent' => $line['discount_percent'],
            'discount_amount' => $line['discount_amount'],
        ], $payload['lines']);

        if (isset($overrides['lines'])) {
            $lines = $overrides['lines'];
            unset($overrides['lines']);
        }

        return $this->asBuyer()->postJson('/api/purchases', array_merge([
            'supplier_id' => $link->buyer_party_id,
            'supplier_name' => $this->seller->name,
            'supplier_gstin' => $this->seller->gstin,
            'invoice_number' => $payload['invoice_number'],
            'invoice_date' => $payload['invoice_date'],
            'place_of_supply' => $payload['place_of_supply'],
            'lines' => $lines,
            'inter_store_document_id' => $document->id,
        ], $overrides));
    }

    public function test_intrastate_conversion_matches_to_paisa_and_moves_buyer_stock_and_ledger(): void
    {
        $this->link();
        $document = $this->sentDocument();

        $this->decide($document, ['decision' => 'accept_all'])->assertOk();
        $this->assertSame('accepted', $document->fresh()->status);

        $payload = $this->payload($document);
        $this->assertSame(0, $payload['mismatch_paise']);
        $this->assertFalse($payload['mismatch_reason_required']);
        $this->assertEquals(252, $payload['buyer_preview']['grand_total']);
        $this->assertEquals(13.5, $payload['buyer_preview']['cgst_total']);
        $this->assertEquals(13.5, $payload['buyer_preview']['sgst_total']);
        $this->assertEquals(0, $payload['buyer_preview']['igst_total']);
        $this->assertSame($document->link->buyer_party_id, $payload['supplier']['id']);

        $response = $this->postPurchase($document, $payload)->assertCreated();
        $purchase = Purchase::findOrFail($response->json('purchase.id'));

        $this->assertEquals(252, (float) $purchase->grand_total);
        $this->assertEquals(13.5, (float) $purchase->cgst_total);
        $this->assertEquals(13.5, (float) $purchase->sgst_total);
        $this->assertEquals(0, (float) $purchase->igst_total);
        $this->assertSame('INV-IDP-1', $purchase->supplier_invoice_no);

        $fresh = $document->fresh();
        $this->assertSame('posted', $fresh->status);
        $this->assertSame($purchase->id, (int) $fresh->target_purchase_id);
        $this->assertSame($purchase->document_number, $fresh->buyer_purchase_number);
        $this->assertSame(0, (int) $fresh->mismatch_paise);

        // 10 packs + 1 free of 10 = 110 base units on the buyer's shelf.
        $buyerProduct = Product::where('store_id', $this->buyer->id)->sole();
        $this->assertEquals(110, (float) $buyerProduct->current_stock);
        $batch = ProductBatch::where('store_id', $this->buyer->id)->where('batch_no', 'IDP-B1')->sole();
        $this->assertEquals(110, (float) $batch->stock_qty);

        $ledger = StockLedgerEntry::where('store_id', $this->buyer->id)->where('event_type', 'PURCHASE_RECEIPT')->sole();
        $this->assertEquals(110, (float) $ledger->qty_delta);

        // Credit purchase: the seller store is now a supplier owed ₹252.
        $supplier = Party::findOrFail($document->link->buyer_party_id);
        $this->assertEquals(252, (float) $supplier->current_balance);

        // The seller's own shelf never moved — its sale already booked out.
        $this->assertEquals(500, (float) Product::where('store_id', $this->seller->id)->value('current_stock'));

        $this->assertDatabaseHas('notifications', [
            'store_id' => $this->seller->id,
            'type' => 'inter_store_purchase_posted',
        ]);
    }

    public function test_interstate_conversion_uses_igst(): void
    {
        $this->buyer->update(['state_code' => '29', 'gstin' => '29AAACB2222B1Z6']);
        $this->link();
        $document = $this->sentDocument(10, ['cgst_total' => 0, 'sgst_total' => 0, 'igst_total' => 27]);

        $this->decide($document, ['decision' => 'accept_all'])->assertOk();
        $payload = $this->payload($document);

        $this->assertTrue($payload['buyer_preview']['is_interstate']);
        $this->assertEquals(27, $payload['buyer_preview']['igst_total']);
        $this->assertEquals(0, $payload['buyer_preview']['cgst_total']);
        $this->assertSame(0, $payload['mismatch_paise']);

        $response = $this->postPurchase($document, $payload)->assertCreated();
        $purchase = Purchase::findOrFail($response->json('purchase.id'));
        $this->assertEquals(27, (float) $purchase->igst_total);
        $this->assertEquals(252, (float) $purchase->grand_total);
        $this->assertTrue((bool) $purchase->is_interstate);
    }

    public function test_partial_acceptance_books_only_accepted_units_and_needs_a_mismatch_reason(): void
    {
        $this->link();
        $document = $this->sentDocument();
        $line = $document->lines()->sole();

        $this->decide($document, [
            'decision' => 'partial',
            'lines' => [['line_id' => $line->id, 'accepted_qty' => 55, 'reject_reason' => 'Half the strips crushed']],
        ])->assertOk();

        $fresh = $document->fresh();
        $this->assertSame('partially_accepted', $fresh->status);
        $line->refresh();
        $this->assertEquals(55, (float) $line->accepted_qty);
        $this->assertEquals(55, (float) $line->rejected_qty);

        $payload = $this->payload($document);
        $this->assertEquals(126, $payload['buyer_preview']['grand_total']);
        $this->assertTrue($payload['mismatch_reason_required']);

        // Without a reason the gate refuses and nothing is written.
        $this->postPurchase($document, $payload)->assertStatus(422);
        $this->assertSame(0, Purchase::count());
        $this->assertEquals(0, (float) Product::where('store_id', $this->buyer->id)->value('current_stock'));

        $response = $this->postPurchase($document, $payload, [
            'mismatch_reason' => 'Accepted 55 of 110 units; rest crushed in transit',
        ])->assertCreated();

        $purchase = Purchase::findOrFail($response->json('purchase.id'));
        $this->assertEquals(126, (float) $purchase->grand_total);
        $this->assertEquals(55, (float) Product::where('store_id', $this->buyer->id)->value('current_stock'));

        $fresh = $document->fresh();
        $this->assertSame('posted', $fresh->status);
        $this->assertSame(-12600, (int) $fresh->mismatch_paise);
        $this->assertSame('Accepted 55 of 110 units; rest crushed in transit', $fresh->mismatch_reason);
    }

    public function test_edited_rate_beyond_tolerance_requires_a_reason(): void
    {
        $this->link();
        $document = $this->sentDocument();
        $this->decide($document, ['decision' => 'accept_all'])->assertOk();
        $payload = $this->payload($document);

        $edited = $payload['lines'];
        $edited[0]['purchase_rate'] = round($edited[0]['purchase_rate'] + 1, 4);

        $response = $this->postPurchase($document, $payload, ['lines' => $edited])->assertStatus(422);
        $this->assertStringContainsString('IST_MISMATCH_REASON_REQUIRED', $response->json('errors.mismatch_reason.0'));
        $this->assertSame(0, Purchase::count());

        $this->postPurchase($document, $payload, [
            'lines' => $edited,
            'mismatch_reason' => 'Renegotiated rate at the counter',
        ])->assertCreated();

        $fresh = $document->fresh();
        $this->assertSame('posted', $fresh->status);
        $this->assertGreaterThan(0, (int) $fresh->mismatch_paise);
    }

    public function test_rejection_needs_a_reason_and_blocks_the_purchase(): void
    {
        $this->link();
        $document = $this->sentDocument();
        $payload = $this->payload($document);

        $this->decide($document, ['decision' => 'reject'])->assertStatus(422);

        // The sending store cannot decide for the buyer.
        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->seller->id])
            ->postJson("/api/inter-store/documents/{$document->id}/decide", ['decision' => 'accept_all'])
            ->assertStatus(422);

        $this->decide($document, ['decision' => 'reject', 'reason' => 'Never ordered this'])->assertOk();
        $this->assertSame('rejected', $document->fresh()->status);

        $this->postPurchase($document, $payload)->assertStatus(422);
        $this->assertSame(0, Purchase::count());

        $this->assertDatabaseHas('notifications', [
            'store_id' => $this->seller->id,
            'type' => 'inter_store_document_decided',
        ]);
    }

    public function test_a_conversion_cannot_post_twice(): void
    {
        $this->link();
        $document = $this->sentDocument();
        $this->decide($document, ['decision' => 'accept_all'])->assertOk();
        $payload = $this->payload($document);

        $first = $this->postPurchase($document, $payload)->assertCreated();
        $second = $this->postPurchase($document, $payload)->assertOk();

        $this->assertTrue($second->json('replayed'));
        $this->assertSame($first->json('purchase.id'), $second->json('purchase.id'));
        $this->assertSame(1, Purchase::count());
        $this->assertEquals(110, (float) Product::where('store_id', $this->buyer->id)->value('current_stock'));
    }

    public function test_accept_all_requires_every_line_mapped(): void
    {
        $this->link();
        $sellerProduct = $this->product($this->seller);

        $invoice = Invoice::create([
            'store_id' => $this->seller->id,
            'invoice_number' => 'INV-IDP-2',
            'invoice_date' => '2026-12-12',
            'module_key' => 'billing',
            'status' => 'issued',
            'taxable_subtotal' => 100,
            'tax_total' => 12,
            'grand_total' => 112,
        ]);
        InvoiceItem::create([
            'invoice_id' => $invoice->id,
            'product_id' => $sellerProduct->id,
            'product_name' => $sellerProduct->name,
            'batch_no' => 'IDP-B2',
            'expiry_date' => '2029-06-30',
            'qty' => 4,
            'units_per_pack' => 10,
            'unit_price' => 25,
            'taxable_amount' => 100,
            'gst_percent' => 12,
            'tax_amount' => 12,
            'total_amount' => 112,
        ]);

        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->seller->id])
            ->postJson("/api/invoices/{$invoice->id}/send-to-store", ['to_store_id' => $this->buyer->id])
            ->assertCreated();
        $document = InterStoreDocument::sole();

        $this->decide($document, ['decision' => 'accept_all'])->assertStatus(422);

        $buyerProduct = $this->product($this->buyer);
        $this->asBuyer()->postJson("/api/inter-store/documents/{$document->id}/map", [
            'lines' => [['line_id' => $document->lines()->sole()->id, 'buyer_product_id' => $buyerProduct->id]],
        ])->assertOk();

        $this->decide($document, ['decision' => 'accept_all'])->assertOk();
        $this->assertSame('accepted', $document->fresh()->status);
    }

    public function test_unit_conversion_with_free_qty_keeps_the_paisa_total(): void
    {
        $this->link();
        $document = $this->sentDocument(15);

        $this->decide($document, ['decision' => 'accept_all'])->assertOk();
        $payload = $this->payload($document);

        // 110 base units into packs of 15: 7 packs + 5 loose.
        $this->assertSame(7, $payload['lines'][0]['pack_qty']);
        $this->assertEquals(5, $payload['lines'][0]['loose_qty']);
        $this->assertStringContainsString('packs of 15', (string) $payload['lines'][0]['conversion_note']);
        $this->assertSame(0, $payload['mismatch_paise']);
        $this->assertEquals(252, $payload['buyer_preview']['grand_total']);

        $this->postPurchase($document, $payload)->assertCreated();
        $this->assertEquals(110, (float) Product::where('store_id', $this->buyer->id)->value('current_stock'));
        $this->assertSame(0, (int) $document->fresh()->mismatch_paise);
    }
}