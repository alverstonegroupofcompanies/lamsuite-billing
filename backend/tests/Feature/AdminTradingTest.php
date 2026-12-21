<?php

namespace Tests\Feature;

use App\Models\InterStoreDocument;
use App\Models\Invoice;
use App\Models\InvoiceItem;
use App\Models\Party;
use App\Models\Product;
use App\Models\Purchase;
use App\Models\Store;
use App\Models\StoreTradingLink;
use App\Models\TransferProductMapping;
use App\Models\User;
use App\Services\Trading\StoreTradingLinkService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * IST-007/009/012/016 — the owner's side: mapping manager (CRUD, import,
 * unmapped), monitoring (filters, export, audit trail), owner actions
 * (resend, cancel, reassign, post) and the reconciliation/report pair.
 */
class AdminTradingTest extends TestCase
{
    use RefreshDatabase;

    private Store $seller;
    private Store $buyer;
    private Store $outsider;
    private User $superAdmin;

    protected function setUp(): void
    {
        parent::setUp();

        $this->seller = Store::create(['name' => 'Seller Store', 'code' => 'IST-S', 'state_code' => '32', 'gstin' => '32AAACS1111A1Z5', 'is_active' => true]);
        $this->buyer = Store::create(['name' => 'Buyer Store', 'code' => 'IST-B', 'state_code' => '29', 'gstin' => '29AAACB2222B1Z6', 'is_active' => true]);
        $this->outsider = Store::create(['name' => 'Outsider', 'code' => 'IST-X', 'state_code' => '32', 'is_active' => true]);

        $this->superAdmin = User::create([
            'name' => 'Super Admin', 'email' => 'super@ist.in',
            'password' => bcrypt('password123'), 'role' => 'super_admin', 'store_id' => null,
        ]);
    }

    private function admin(): static
    {
        return $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->seller->id]);
    }

    private function link(array $settings = [], ?Store $buyer = null): StoreTradingLink
    {
        return app(StoreTradingLinkService::class)->link($this->seller->id, ($buyer ?? $this->buyer)->id, $settings, $this->superAdmin);
    }

    private function sellerProduct(string $barcode = '8901000000011', string $name = 'QA Paracetamol 650mg'): Product
    {
        return Product::create([
            'store_id' => $this->seller->id,
            'name' => $name,
            'barcode' => $barcode,
            'hsn_sac_code' => '30049099',
            'mrp' => 30,
            'sel_rate' => 25,
            'gst_percent' => 12,
            'units_per_pack' => 10,
            'current_stock' => 100,
        ]);
    }

    private function buyerProduct(string $barcode = '8901000000011', int $upp = 10, string $name = 'QA Paracetamol 650mg'): Product
    {
        return Product::create([
            'store_id' => $this->buyer->id,
            'name' => $name,
            'barcode' => $barcode,
            'hsn_sac_code' => '30049099',
            'mrp' => 30,
            'sel_rate' => 26,
            'gst_percent' => 12,
            'units_per_pack' => $upp,
            'current_stock' => 0,
        ]);
    }

    private function invoice(Product $product, string $number = 'INV-IST-1'): Invoice
    {
        $invoice = Invoice::create([
            'store_id' => $this->seller->id,
            'invoice_number' => $number,
            'invoice_date' => '2026-12-12',
            'module_key' => 'billing',
            'status' => 'issued',
            'subtotal' => 250,
            'taxable_subtotal' => 225,
            'tax_total' => 27,
            'grand_total' => 252,
            'payment_mode' => 'Credit',
            'payment_status' => 'unpaid',
        ]);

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

    private function send(Invoice $invoice, ?Store $to = null): InterStoreDocument
    {
        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->seller->id])
            ->postJson("/api/invoices/{$invoice->id}/send-to-store", ['to_store_id' => ($to ?? $this->buyer)->id])
            ->assertCreated();

        return InterStoreDocument::where('source_invoice_id', $invoice->id)->sole();
    }

    public function test_mapping_crud_is_manual_and_audited(): void
    {
        $link = $this->link();
        $source = $this->sellerProduct();
        $dest = $this->buyerProduct('8901000000028');

        $this->admin()->postJson('/api/admin/trading/mappings', [
            'link_id' => $link->id,
            'source_product_id' => $source->id,
            'dest_product_id' => $dest->id,
        ])->assertCreated();

        $mapping = TransferProductMapping::sole();
        $this->assertSame('manual', $mapping->matched_by);
        $this->assertDatabaseHas('audit_logs', ['action' => 'ist_mapping_saved', 'entity_type' => 'TransferProductMapping']);

        $list = $this->admin()->getJson('/api/admin/trading/mappings?link_id=' . $link->id)->assertOk();
        $this->assertCount(1, $list->json('mappings'));
        $this->assertSame($source->name, $list->json('mappings.0.source_product.name'));

        // A product of the selling store is not a valid source for another pair's leg.
        $this->admin()->postJson('/api/admin/trading/mappings', [
            'link_id' => $link->id,
            'source_product_id' => $dest->id,
            'dest_product_id' => $dest->id,
        ])->assertStatus(422);
    }

    public function test_mapping_update_and_delete(): void
    {
        $link = $this->link();
        $source = $this->sellerProduct();
        $dest = $this->buyerProduct('8901000000028');
        $other = $this->buyerProduct('8901000000035');

        $this->admin()->postJson('/api/admin/trading/mappings', [
            'link_id' => $link->id,
            'source_product_id' => $source->id,
            'dest_product_id' => $dest->id,
        ])->assertCreated();
        $mapping = TransferProductMapping::sole();

        $this->admin()->putJson("/api/admin/trading/mappings/{$mapping->id}", ['dest_product_id' => $other->id])->assertOk();
        $this->assertSame($other->id, (int) $mapping->fresh()->dest_product_id);

        // A product of the selling store is not a valid destination.
        $this->admin()->putJson("/api/admin/trading/mappings/{$mapping->id}", ['dest_product_id' => $source->id])->assertStatus(422);

        $this->admin()->deleteJson("/api/admin/trading/mappings/{$mapping->id}")->assertOk();
        $this->assertSame(0, TransferProductMapping::count());
        $this->assertDatabaseHas('audit_logs', ['action' => 'ist_mapping_deleted']);
    }

    public function test_import_dry_run_reports_without_writing_then_commit(): void
    {
        $link = $this->link();
        $sourceA = $this->sellerProduct('8901000000011', 'QA Paracetamol 650mg');
        $sourceB = $this->sellerProduct('8901000000042', 'QA Cetirizine 10mg');
        $destA = $this->buyerProduct('8901000000011');
        $destB = $this->buyerProduct('8901000000059', 10, 'QA Cetirizine 10mg');

        $rows = [
            ['source_barcode' => '8901000000011', 'dest_barcode' => '8901000000011'],
            ['source_name' => 'qa cetirizine 10mg', 'dest_name' => 'QA Cetirizine 10mg'],
            ['source_barcode' => '0000000000000', 'dest_barcode' => '8901000000011'],
        ];

        $dry = $this->admin()->postJson('/api/admin/trading/mappings/import', [
            'link_id' => $link->id, 'dry_run' => true, 'rows' => $rows,
        ])->assertOk();
        $dry->assertJsonPath('imported', 2)->assertJsonPath('failed', 1)->assertJsonPath('dry_run', true);
        $this->assertSame(0, TransferProductMapping::count());

        $this->admin()->postJson('/api/admin/trading/mappings/import', [
            'link_id' => $link->id, 'rows' => $rows,
        ])->assertOk()->assertJsonPath('imported', 2);

        $this->assertSame(2, TransferProductMapping::count());
        $this->assertDatabaseHas('transfer_product_mappings', [
            'source_product_id' => $sourceB->id, 'dest_product_id' => $destB->id, 'matched_by' => 'manual',
        ]);
        $this->assertDatabaseHas('audit_logs', ['action' => 'ist_mappings_imported']);
        $this->assertSame($destA->id, (int) TransferProductMapping::where('source_product_id', $sourceA->id)->sole()->dest_product_id);
    }

    public function test_unmapped_lists_seller_products_without_a_mapping(): void
    {
        $link = $this->link();
        $mapped = $this->sellerProduct('8901000000011', 'QA Paracetamol 650mg');
        $unmapped = $this->sellerProduct('8901000000042', 'QA Cetirizine 10mg');
        TransferProductMapping::create([
            'from_store_id' => $this->seller->id, 'to_store_id' => $this->buyer->id,
            'source_product_id' => $mapped->id, 'dest_product_id' => $this->buyerProduct()->id, 'matched_by' => 'manual',
        ]);

        $response = $this->admin()->getJson('/api/admin/trading/mappings/unmapped?link_id=' . $link->id)->assertOk();
        $products = $response->json('products');
        $this->assertCount(1, $products);
        $this->assertSame($unmapped->id, $products[0]['id']);
    }

    public function test_documents_monitor_filters_export_and_audit_trail(): void
    {
        $this->link();
        $document = $this->send($this->invoice($this->sellerProduct()));

        $list = $this->admin()->getJson('/api/admin/trading/documents')->assertOk();
        $this->assertCount(1, $list->json('documents'));
        $this->assertSame(1, $list->json('documents.0.unmapped_lines_count'));

        $this->assertCount(1, $this->admin()->getJson('/api/admin/trading/documents?status=sent,received')->assertOk()->json('documents'));
        $this->assertCount(0, $this->admin()->getJson('/api/admin/trading/documents?status=posted')->assertOk()->json('documents'));
        $this->assertCount(1, $this->admin()->getJson('/api/admin/trading/documents?search=INV-IST')->assertOk()->json('documents'));
        $this->assertCount(0, $this->admin()->getJson('/api/admin/trading/documents?search=NOPE')->assertOk()->json('documents'));

        $export = $this->admin()->get('/api/admin/trading/documents?export=true')->assertOk();
        $this->assertStringContainsString('text/csv', $export->headers->get('Content-Type'));
        $this->assertStringContainsString('INV-IST-1', $export->getContent());

        $show = $this->admin()->getJson("/api/admin/trading/documents/{$document->id}")->assertOk();
        $this->assertSame('INV-IST-1', $show->json('document.seller_invoice_number'));
        $this->assertContains('ist_document_sent', array_column($show->json('audits'), 'action'));
    }

    public function test_outsider_owner_sees_no_documents(): void
    {
        $this->link();
        $document = $this->send($this->invoice($this->sellerProduct()));

        $owner = User::create([
            'name' => 'Outsider Owner', 'email' => 'owner@ist-x.in',
            'password' => bcrypt('password123'), 'role' => 'store_owner', 'store_id' => $this->outsider->id,
        ]);

        $this->actingAs($owner, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->outsider->id])
            ->getJson('/api/admin/trading/documents')->assertOk()->assertJsonCount(0, 'documents');

        $this->actingAs($owner, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->outsider->id])
            ->getJson("/api/admin/trading/documents/{$document->id}")->assertNotFound();
    }

    public function test_admin_sends_a_sales_invoice_to_a_linked_store(): void
    {
        $this->link();
        $invoice = $this->invoice($this->sellerProduct());

        $targets = $this->admin()->getJson("/api/admin/trading/invoices/{$invoice->id}/targets")->assertOk();
        $this->assertSame([$this->buyer->id], collect($targets->json('targets'))->pluck('store_id')->all());
        $this->assertNull($targets->json('document'));

        $this->admin()->postJson("/api/admin/trading/invoices/{$invoice->id}/send", [
            'to_store_id' => $this->buyer->id,
            'idempotency_key' => 'admin-send-test-1',
        ])->assertCreated();

        $document = InterStoreDocument::where('source_invoice_id', $invoice->id)->sole();
        $this->assertSame('sent', $document->status);
        $this->assertSame($this->buyer->id, (int) $document->link->buyer_store_id);

        // Sent once: the second ask reports the document that exists.
        $this->admin()->getJson("/api/admin/trading/invoices/{$invoice->id}/targets")
            ->assertOk()->assertJsonPath('document.status', 'sent');
        $this->admin()->postJson("/api/admin/trading/invoices/{$invoice->id}/send", [
            'to_store_id' => $this->buyer->id,
            'idempotency_key' => 'admin-send-test-2',
        ])->assertOk();
        $this->assertSame(1, InterStoreDocument::where('source_invoice_id', $invoice->id)->count());

        $this->admin()->getJson('/api/admin/invoices')->assertOk()
            ->assertJsonPath('data.0.inter_store_status', 'sent')
            ->assertJsonPath('data.0.inter_store_to_store', 'Buyer Store');
    }

    public function test_admin_send_maps_a_picked_product_and_previews_matches(): void
    {
        $this->link();
        $invoice = $this->invoice($this->sellerProduct());
        $pick = $this->buyerProduct('8901999999999', 10, 'Buyer Own Paracetamol');

        // Nothing matches yet: the preview says so, and the buyer catalog is searchable.
        $this->admin()->getJson("/api/admin/trading/invoices/{$invoice->id}/preview?to_store_id={$this->buyer->id}")
            ->assertOk()->assertJsonPath('lines.0.match', null);
        $this->admin()->getJson("/api/admin/trading/invoices/{$invoice->id}/buyer-products?to_store_id={$this->buyer->id}&search=Own")
            ->assertOk()->assertJsonPath('products.0.id', $pick->id);

        $this->admin()->postJson("/api/admin/trading/invoices/{$invoice->id}/send", [
            'to_store_id' => $this->buyer->id,
            'idempotency_key' => 'admin-send-pick',
            'mappings' => [['seller_product_id' => $invoice->items->first()->product_id, 'buyer_product_id' => $pick->id]],
        ])->assertCreated();

        $line = InterStoreDocument::where('source_invoice_id', $invoice->id)->sole()->lines()->sole();
        $this->assertSame($pick->id, (int) $line->buyer_product_id);
        $this->assertSame('manual', $line->mapping_source);
        $this->assertSame(1, Product::where('store_id', $this->buyer->id)->count());
    }

    public function test_admin_send_adds_unmapped_products_to_the_buyer_catalog(): void
    {
        $this->link();
        $sellerProduct = $this->sellerProduct();
        $invoice = $this->invoice($sellerProduct);

        $this->admin()->postJson("/api/admin/trading/invoices/{$invoice->id}/send", [
            'to_store_id' => $this->buyer->id,
            'idempotency_key' => 'admin-send-create',
        ])->assertCreated();

        $created = Product::where('store_id', $this->buyer->id)->sole();
        $this->assertSame($sellerProduct->name, $created->name);
        $this->assertSame($sellerProduct->barcode, $created->barcode);
        $this->assertEquals(0, $created->current_stock);

        $line = InterStoreDocument::where('source_invoice_id', $invoice->id)->sole()->lines()->sole();
        $this->assertSame($created->id, (int) $line->buyer_product_id);
        $this->assertSame('auto_create', $line->mapping_source);
        $this->assertDatabaseHas('audit_logs', ['action' => 'ist_products_created_on_send']);
    }

    public function test_admin_send_can_keep_lines_unmapped(): void
    {
        $this->link();
        $invoice = $this->invoice($this->sellerProduct());

        $this->admin()->postJson("/api/admin/trading/invoices/{$invoice->id}/send", [
            'to_store_id' => $this->buyer->id,
            'idempotency_key' => 'admin-send-keep',
            'create_missing' => false,
        ])->assertCreated();

        $this->assertSame(0, Product::where('store_id', $this->buyer->id)->count());
        $this->assertNull(InterStoreDocument::where('source_invoice_id', $invoice->id)->sole()->lines()->sole()->buyer_product_id);
    }

    public function test_admin_accepts_then_posts_and_can_reject(): void
    {
        $this->link();
        $this->buyerProduct();
        $document = $this->send($this->invoice($this->sellerProduct()));

        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/decide", ['decision' => 'accept_all'])->assertOk();
        $this->assertSame('accepted', $document->fresh()->status);

        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/post", ['idempotency_key' => 'admin-accept-post'])->assertSuccessful();
        $this->assertSame('posted', $document->fresh()->status);

        $second = $this->send($this->invoice($this->sellerProduct('8901000000022', 'Second'), 'INV-IST-2'));
        $this->admin()->postJson("/api/admin/trading/documents/{$second->id}/decide", ['decision' => 'reject'])->assertStatus(422);
        $this->admin()->postJson("/api/admin/trading/documents/{$second->id}/decide", ['decision' => 'reject', 'reason' => 'Wrong goods'])->assertOk();
        $this->assertSame('rejected', $second->fresh()->status);
    }

    public function test_a_line_sold_without_a_batch_posts_as_no_batch(): void
    {
        $this->link();
        $this->buyerProduct();
        $document = $this->send($this->invoice($this->sellerProduct()));
        $document->lines()->update(['batch_no' => null]);

        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/decide", ['decision' => 'accept_all'])->assertOk();
        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/post", ['idempotency_key' => 'no-batch-post'])->assertSuccessful();

        $this->assertDatabaseHas('purchase_items', ['batch_no' => 'NO BATCH']);
    }

    public function test_admin_send_refuses_an_unlinked_store(): void
    {
        $this->link();
        $invoice = $this->invoice($this->sellerProduct());

        $this->admin()->postJson("/api/admin/trading/invoices/{$invoice->id}/send", [
            'to_store_id' => $this->outsider->id,
            'idempotency_key' => 'admin-send-test-3',
        ])->assertStatus(422);
        $this->assertSame(0, InterStoreDocument::count());
    }

    public function test_resend_renotifies_and_reopens_a_rejected_document(): void
    {
        $this->link();
        $document = $this->send($this->invoice($this->sellerProduct()));
        $line = $document->lines()->sole();

        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->buyer->id])
            ->postJson("/api/inter-store/documents/{$document->id}/decide", ['decision' => 'reject', 'reason' => 'Not needed'])
            ->assertOk();
        $this->assertSame('rejected', $document->fresh()->status);

        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/resend")->assertOk();

        $fresh = $document->fresh();
        $this->assertSame('sent', $fresh->status);
        $this->assertNull($fresh->reject_reason);
        $this->assertNull($line->fresh()->rejected_qty);
        $this->assertDatabaseHas('notifications', ['store_id' => $this->buyer->id, 'type' => 'inter_store_invoice_resent']);
        $this->assertDatabaseHas('audit_logs', ['action' => 'ist_document_resent']);

        // The till's own resend is the seller's alone.
        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->buyer->id])
            ->postJson("/api/inter-store/documents/{$document->id}/resend")->assertStatus(422);
        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->seller->id])
            ->postJson("/api/inter-store/documents/{$document->id}/resend")->assertOk();

        $document->update(['status' => 'posted']);
        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/resend")->assertStatus(422);
    }

    public function test_admin_cancel_unposted_only(): void
    {
        $this->link();
        $document = $this->send($this->invoice($this->sellerProduct()));

        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/cancel", ['reason' => 'Wrong bill'])->assertOk();
        $this->assertSame('cancelled', $document->fresh()->status);
        $this->assertDatabaseHas('notifications', ['store_id' => $this->buyer->id, 'type' => 'inter_store_invoice_cancelled']);

        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/cancel", ['reason' => 'Again'])->assertStatus(422);
    }

    public function test_reassign_moves_pending_document_to_another_linked_store(): void
    {
        $this->link();
        $buyer2 = Store::create(['name' => 'Buyer Two', 'code' => 'IST-B2', 'state_code' => '29', 'gstin' => '29AAACB3333B1Z7', 'is_active' => true]);
        $newLink = $this->link([], $buyer2);

        $document = $this->send($this->invoice($this->sellerProduct()));
        $line = $document->lines()->sole();
        $line->update(['buyer_product_id' => $this->buyerProduct()->id, 'mapping_source' => 'manual', 'accepted_qty' => 110]);
        $document->update(['status' => 'in_review']);

        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/reassign", ['to_store_id' => $buyer2->id])->assertOk();

        $fresh = $document->fresh();
        $this->assertSame($newLink->id, (int) $fresh->link_id);
        $this->assertSame('sent', $fresh->status);
        $freshLine = $line->fresh();
        $this->assertNull($freshLine->buyer_product_id);
        $this->assertNull($freshLine->accepted_qty);
        $this->assertNull($freshLine->mapping_source);
        $this->assertDatabaseHas('notifications', ['store_id' => $buyer2->id, 'type' => 'inter_store_invoice_sent']);
        $this->assertDatabaseHas('audit_logs', ['action' => 'ist_document_reassigned']);

        // No link to a third store, and a decided document cannot move.
        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/reassign", ['to_store_id' => $this->outsider->id])->assertStatus(422);
        $document->update(['status' => 'posted']);
        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/reassign", ['to_store_id' => $this->buyer->id])->assertStatus(422);
    }

    public function test_admin_post_files_the_purchase_through_the_normal_path(): void
    {
        $link = $this->link(['auto_accept' => true]);
        $sellerProduct = $this->sellerProduct();
        $buyerProduct = $this->buyerProduct();
        $document = $this->send($this->invoice($sellerProduct));
        $this->assertSame('accepted', $document->fresh()->status);

        $response = $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/post")->assertCreated();
        $purchaseId = $response->json('purchase.id');

        $purchase = Purchase::find($purchaseId);
        $this->assertEquals(252, (float) $purchase->grand_total);
        $this->assertEquals(27, (float) $purchase->igst_total);
        $this->assertSame($this->buyer->id, (int) $purchase->store_id);

        $fresh = $document->fresh();
        $this->assertSame('posted', $fresh->status);
        $this->assertSame($purchaseId, (int) $fresh->target_purchase_id);
        $this->assertSame(0, (int) $fresh->mismatch_paise);

        $this->assertEquals(110, (float) $buyerProduct->fresh()->current_stock);
        $this->assertEquals(100, (float) $sellerProduct->fresh()->current_stock);
        $this->assertEquals(252, (float) Party::find($link->buyer_party_id)->current_balance);
        $this->assertDatabaseHas('stock_ledger_entries', ['store_id' => $this->buyer->id, 'event_type' => 'PURCHASE_RECEIPT', 'reference_id' => (string) $purchaseId]);
        $this->assertDatabaseHas('audit_logs', ['action' => 'ist_document_posted']);

        // A retry opens the same purchase; nothing moves twice.
        $retry = $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/post")->assertOk();
        $retry->assertJsonPath('replayed', true)->assertJsonPath('purchase.id', $purchaseId);
        $this->assertEquals(110, (float) $buyerProduct->fresh()->current_stock);
        $this->assertSame(1, Purchase::count());
    }

    public function test_admin_post_gates_mismatch_and_unmapped_lines(): void
    {
        $this->link();
        $this->buyerProduct('8901000000011');
        $document = $this->send($this->invoice($this->sellerProduct()));
        $line = $document->lines()->sole();

        $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->buyer->id])
            ->postJson("/api/inter-store/documents/{$document->id}/decide", [
                'decision' => 'partial',
                'lines' => [['line_id' => $line->id, 'accepted_qty' => 55, 'reject_reason' => 'Damaged strips']],
            ])->assertOk();

        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/post")->assertStatus(422);
        $this->assertSame(0, Purchase::count());

        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/post", ['mismatch_reason' => 'Half the bill refused'])
            ->assertCreated();
        $this->assertSame(-12600, (int) $document->fresh()->mismatch_paise);
        $this->assertSame('Half the bill refused', $document->fresh()->mismatch_reason);

        // An accepted document with an unmapped line cannot post.
        $second = $this->send($this->invoice($this->sellerProduct('8901000000097'), 'INV-IST-2'));
        $second->update(['status' => 'accepted']);
        $this->admin()->postJson("/api/admin/trading/documents/{$second->id}/post")->assertStatus(422);
        $this->assertSame(1, Purchase::count());
    }

    public function test_reconciliation_and_report_by_pair_and_period(): void
    {
        $this->link(['auto_accept' => true]);
        $this->buyerProduct();
        $document = $this->send($this->invoice($this->sellerProduct()));
        $this->admin()->postJson("/api/admin/trading/documents/{$document->id}/post")->assertCreated();

        $recon = $this->admin()->getJson('/api/admin/trading/reconciliation')->assertOk()->json('links.0');
        $this->assertSame(1, $recon['counts']['posted']);
        $this->assertSame(0, $recon['pending_documents_count']);
        $this->assertEquals(252, $recon['seller_grand_total']);
        $this->assertEquals(252, $recon['buyer_grand_total']);
        $this->assertSame(0, $recon['mismatch_paise_total']);

        $today = now()->toDateString();
        $report = $this->admin()->getJson("/api/admin/reports/inter-store?from={$today}&to={$today}")->assertOk()->json('pairs.0');
        $this->assertSame(1, $report['documents_count']);
        $this->assertSame(1, $report['posted_count']);
        $this->assertEquals(252, $report['seller_grand_total']);
        $this->assertEquals(252, $report['buyer_grand_total']);
        $this->assertEquals(27, $report['igst_total']);
        $this->assertEquals(0, $report['cgst_total']);

        $empty = $this->admin()->getJson('/api/admin/reports/inter-store?from=2020-01-01&to=2020-01-31')->assertOk()->json('pairs.0');
        $this->assertSame(0, $empty['documents_count']);
    }
}