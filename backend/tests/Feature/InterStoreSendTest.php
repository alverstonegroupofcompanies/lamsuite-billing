<?php

namespace Tests\Feature;

use App\Models\InterStoreDocument;
use App\Models\Invoice;
use App\Models\InvoiceItem;
use App\Models\Notification;
use App\Models\Product;
use App\Models\Store;
use App\Models\StoreTradingLink;
use App\Models\TransferProductMapping;
use App\Models\User;
use App\Services\Sales\InvoiceCancellationService;
use App\Services\Trading\StoreTradingLinkService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * IST-006/007/008/013/014 — the send leg: a posted sales invoice becomes a
 * frozen snapshot the buyer reviews, once per invoice, and a void follows it.
 */
class InterStoreSendTest extends TestCase
{
    use RefreshDatabase;

    private Store $seller;
    private Store $buyer;
    private User $superAdmin;

    protected function setUp(): void
    {
        parent::setUp();

        $this->seller = Store::create(['name' => 'Seller Store', 'code' => 'IST-S', 'state_code' => '32', 'gstin' => '32AAACS1111A1Z5', 'is_active' => true]);
        $this->buyer = Store::create(['name' => 'Buyer Store', 'code' => 'IST-B', 'state_code' => '29', 'gstin' => '29AAACB2222B1Z6', 'is_active' => true]);

        $this->superAdmin = User::create([
            'name' => 'Super Admin',
            'email' => 'super@ist.in',
            'password' => bcrypt('password123'),
            'role' => 'super_admin',
            'store_id' => null,
        ]);
    }

    private function link(array $settings = []): StoreTradingLink
    {
        return app(StoreTradingLinkService::class)->link($this->seller->id, $this->buyer->id, $settings, $this->superAdmin);
    }

    private function sellerProduct(string $barcode = '8901000000011'): Product
    {
        return Product::create([
            'store_id' => $this->seller->id,
            'name' => 'QA Paracetamol 650mg',
            'barcode' => $barcode,
            'hsn_sac_code' => '30049099',
            'mrp' => 30,
            'sel_rate' => 25,
            'gst_percent' => 12,
            'units_per_pack' => 10,
            'current_stock' => 100,
        ]);
    }

    private function invoice(Product $product, array $overrides = []): Invoice
    {
        $invoice = Invoice::create(array_merge([
            'store_id' => $this->seller->id,
            'invoice_number' => 'INV-IST-1',
            'invoice_date' => '2026-12-12',
            'module_key' => 'billing',
            'status' => 'issued',
            'subtotal' => 250,
            'taxable_subtotal' => 225,
            'tax_total' => 27,
            'grand_total' => 252,
            'payment_mode' => 'Credit',
            'payment_status' => 'unpaid',
        ], $overrides));

        InvoiceItem::create([
            'invoice_id' => $invoice->id,
            'product_id' => $product->id,
            'product_name' => $product->name,
            'batch_no' => 'IST-B1',
            'expiry_date' => '2029-06-30',
            'qty' => 10,
            'free_qty' => 1,
            'loose_qty' => 0,
            'free_loose_qty' => 0,
            'units_per_pack' => 10,
            'unit_price' => 25,
            'mrp' => 30,
            'discount_percent' => 10,
            'taxable_amount' => 225,
            'gst_percent' => 12,
            'tax_amount' => 27,
            'total_amount' => 252,
        ]);

        return $invoice;
    }

    private function send(Invoice $invoice, array $body = [], ?Store $as = null): \Illuminate\Testing\TestResponse
    {
        return $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) ($as ?? $this->seller)->id])
            ->postJson("/api/invoices/{$invoice->id}/send-to-store", $body + ['to_store_id' => $this->buyer->id]);
    }

    private function voidInvoice(Invoice $invoice, string $reason): void
    {
        $token = 'ist-grant-' . $invoice->id;
        \App\Models\InvoiceApproval::create([
            'store_id' => $invoice->store_id,
            'invoice_id' => $invoice->id,
            'action' => 'cancel',
            'mode' => 'manager',
            'status' => 'used',
            'approved_by_user_id' => $this->superAdmin->id,
            'approved_by_name' => 'Super Admin',
            'token_hash' => hash('sha256', $token),
            'expires_at' => now()->addMinutes(10),
        ]);

        app(InvoiceCancellationService::class)->cancel($invoice->fresh(), $reason, $this->superAdmin->id, $token);
    }

    public function test_send_snapshots_lines_totals_and_notifies_the_buyer(): void
    {
        $this->link();
        $product = $this->sellerProduct();
        $invoice = $this->invoice($product);

        $this->send($invoice)->assertCreated();

        $document = InterStoreDocument::sole();
        $this->assertSame('invoice', $document->kind);
        $this->assertSame('sent', $document->status);
        $this->assertSame('INV-IST-1', $document->seller_invoice_number);
        $this->assertEquals(252, (float) $document->seller_grand_total);

        $line = $document->lines()->sole();
        $this->assertSame('QA Paracetamol 650mg', $line->seller_product_name);
        $this->assertSame('8901000000011', $line->seller_barcode);
        $this->assertSame('30049099', $line->seller_hsn);
        $this->assertEquals(10, (float) $line->qty);
        $this->assertEquals(1, (float) $line->free_qty);
        $this->assertEquals(252, (float) $line->total_amount);

        // The snapshot survives the seller deleting the product afterwards.
        $product->delete();
        $line->refresh();
        $this->assertSame('8901000000011', $line->seller_barcode);
        $this->assertSame('QA Paracetamol 650mg', $line->seller_product_name);

        $notification = Notification::where('store_id', $this->buyer->id)->where('type', 'inter_store_invoice_sent')->sole();
        $this->assertSame($document->id, $notification->data['document_id']);

        $this->assertDatabaseHas('audit_logs', [
            'action' => 'ist_document_sent',
            'entity_type' => 'InterStoreDocument',
            'store_id' => $this->seller->id,
        ]);
    }

    public function test_send_twice_returns_the_same_document(): void
    {
        $this->link();
        $invoice = $this->invoice($this->sellerProduct());

        $first = $this->send($invoice)->assertCreated();
        $second = $this->send($invoice)->assertOk();

        $this->assertSame($first->json('document.id'), $second->json('document.id'));
        $this->assertSame(1, InterStoreDocument::count());
        $this->assertSame(1, InterStoreDocument::sole()->lines()->count());
    }

    public function test_send_requires_an_enabled_link(): void
    {
        $invoice = $this->invoice($this->sellerProduct());

        $this->send($invoice)->assertStatus(422);

        $link = $this->link();
        $link->update(['enabled' => false]);
        $this->send($invoice)->assertStatus(422);

        $this->assertSame(0, InterStoreDocument::count());
    }

    public function test_cancelled_invoice_cannot_be_sent(): void
    {
        $this->link();
        $invoice = $this->invoice($this->sellerProduct(), ['status' => 'cancelled']);

        $this->send($invoice)->assertStatus(422);
    }

    public function test_auto_accept_resolves_by_barcode_and_remembers_the_pair(): void
    {
        $this->link(['auto_accept' => true]);
        $sellerProduct = $this->sellerProduct();
        $buyerProduct = Product::create([
            'store_id' => $this->buyer->id,
            'name' => 'QA Paracetamol 650mg',
            'barcode' => '8901000000011',
            'hsn_sac_code' => '30049099',
            'mrp' => 30,
            'sel_rate' => 26,
            'gst_percent' => 12,
            'units_per_pack' => 10,
            'current_stock' => 0,
        ]);

        $this->send($this->invoice($sellerProduct))->assertCreated();

        $document = InterStoreDocument::sole();
        $this->assertSame('accepted', $document->status);

        $line = $document->lines()->sole();
        $this->assertSame($buyerProduct->id, (int) $line->buyer_product_id);
        $this->assertSame('barcode', $line->mapping_source);
        $this->assertEquals(110, (float) $line->accepted_qty);

        $this->assertDatabaseHas('transfer_product_mappings', [
            'from_store_id' => $this->seller->id,
            'to_store_id' => $this->buyer->id,
            'source_product_id' => $sellerProduct->id,
            'dest_product_id' => $buyerProduct->id,
            'matched_by' => 'barcode',
        ]);
    }

    public function test_auto_accept_waits_for_a_person_when_a_line_is_unmapped(): void
    {
        $this->link(['auto_accept' => true]);
        $this->send($this->invoice($this->sellerProduct()))->assertCreated();

        $document = InterStoreDocument::sole();
        $this->assertSame('sent', $document->status);
        $this->assertNull($document->lines()->sole()->buyer_product_id);
    }

    public function test_buyer_opening_the_document_marks_it_received_and_outsiders_see_nothing(): void
    {
        $this->link();
        $this->send($this->invoice($this->sellerProduct()))->assertCreated();
        $document = InterStoreDocument::sole();

        $outsider = Store::create(['name' => 'Outsider', 'code' => 'IST-X', 'state_code' => '32', 'is_active' => true]);
        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $outsider->id])
            ->getJson("/api/inter-store/documents/{$document->id}")
            ->assertNotFound();

        $response = $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->buyer->id])
            ->getJson("/api/inter-store/documents/{$document->id}")
            ->assertOk();

        $this->assertSame('received', $document->fresh()->status);
        $this->assertNotNull($document->fresh()->received_at);
        $this->assertSame('8901000000011', $response->json('lines.0.seller_barcode'));
    }

    public function test_documents_list_is_direction_scoped(): void
    {
        $this->link();
        $this->send($this->invoice($this->sellerProduct()))->assertCreated();

        $incoming = $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->buyer->id])
            ->getJson('/api/inter-store/documents?direction=incoming')
            ->assertOk();
        $this->assertCount(1, $incoming->json('documents'));
        $this->assertSame(1, $incoming->json('documents.0.unmapped_lines_count'));

        $outgoingFromBuyer = $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->buyer->id])
            ->getJson('/api/inter-store/documents?direction=outgoing')
            ->assertOk();
        $this->assertCount(0, $outgoingFromBuyer->json('documents'));
    }

    public function test_manual_mapping_wins_and_is_remembered_for_the_pair(): void
    {
        $this->link();
        $sellerProduct = $this->sellerProduct();
        $this->send($this->invoice($sellerProduct))->assertCreated();
        $document = InterStoreDocument::sole();
        $line = $document->lines()->sole();

        $buyerProduct = Product::create([
            'store_id' => $this->buyer->id,
            'name' => 'Paracetamol IP 650',
            'barcode' => '8901000000028',
            'hsn_sac_code' => '30049099',
            'mrp' => 32,
            'sel_rate' => 27,
            'gst_percent' => 12,
            'units_per_pack' => 15,
            'current_stock' => 0,
        ]);

        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->buyer->id])
            ->postJson("/api/inter-store/documents/{$document->id}/map", [
                'lines' => [[
                    'line_id' => $line->id,
                    'buyer_product_id' => $buyerProduct->id,
                    'conversion_note' => 'Seller pack of 10, our pack of 15',
                ]],
            ])
            ->assertOk();

        $line->refresh();
        $this->assertSame($buyerProduct->id, (int) $line->buyer_product_id);
        $this->assertSame('manual', $line->mapping_source);
        $this->assertSame('Seller pack of 10, our pack of 15', $line->conversion_note);
        $this->assertSame('in_review', $document->fresh()->status);

        $mapping = TransferProductMapping::where('source_product_id', $sellerProduct->id)->sole();
        $this->assertSame('manual', $mapping->matched_by);

        // A later machine match must not override the person's choice.
        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->buyer->id])
            ->postJson("/api/inter-store/documents/{$document->id}/map", [
                'lines' => [['line_id' => $line->id, 'buyer_product_id' => $buyerProduct->id]],
            ])
            ->assertOk();
        $this->assertSame('manual', $mapping->fresh()->matched_by);
    }

    public function test_mapping_rejects_a_product_from_another_store(): void
    {
        $this->link();
        $sellerProduct = $this->sellerProduct();
        $this->send($this->invoice($sellerProduct))->assertCreated();
        $document = InterStoreDocument::sole();

        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->buyer->id])
            ->postJson("/api/inter-store/documents/{$document->id}/map", [
                'lines' => [['line_id' => $document->lines()->sole()->id, 'buyer_product_id' => $sellerProduct->id]],
            ])
            ->assertStatus(422);
    }

    public function test_seller_can_withdraw_an_unposted_document_but_the_buyer_cannot(): void
    {
        $this->link();
        $this->send($this->invoice($this->sellerProduct()))->assertCreated();
        $document = InterStoreDocument::sole();

        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->buyer->id])
            ->postJson("/api/inter-store/documents/{$document->id}/cancel", ['reason' => 'Not mine to cancel'])
            ->assertStatus(422);

        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->seller->id])
            ->postJson("/api/inter-store/documents/{$document->id}/cancel", ['reason' => 'Wrong bill sent'])
            ->assertOk();

        $this->assertSame('cancelled', $document->fresh()->status);
        $this->assertDatabaseHas('notifications', [
            'store_id' => $this->buyer->id,
            'type' => 'inter_store_invoice_cancelled',
        ]);
    }

    public function test_voiding_the_invoice_cancels_an_unposted_document(): void
    {
        $this->link();
        $invoice = $this->invoice($this->sellerProduct());
        $this->send($invoice)->assertCreated();
        $document = InterStoreDocument::sole();

        $this->voidInvoice($invoice, 'QA void');

        $fresh = $document->fresh();
        $this->assertSame('cancelled', $fresh->status);
        $this->assertStringContainsString('QA void', (string) $fresh->cancel_reason);
    }

    public function test_voiding_a_posted_invoice_opens_a_return_request_instead_of_deleting(): void
    {
        $this->link();
        $invoice = $this->invoice($this->sellerProduct());
        $this->send($invoice)->assertCreated();
        $document = InterStoreDocument::sole();
        $document->update(['status' => 'posted', 'posted_at' => now()]);

        $this->voidInvoice($invoice, 'QA void after post');

        $this->assertSame('posted', $document->fresh()->status);

        $return = InterStoreDocument::where('kind', 'return_request')->sole();
        $this->assertSame($document->id, (int) $return->original_document_id);
        $this->assertSame('sent', $return->status);
        $this->assertSame($document->lines()->count(), $return->lines()->count());
        $this->assertSame('8901000000011', $return->lines()->sole()->seller_barcode);

        $this->assertDatabaseHas('notifications', [
            'store_id' => $this->buyer->id,
            'type' => 'inter_store_return_request',
        ]);
    }
}