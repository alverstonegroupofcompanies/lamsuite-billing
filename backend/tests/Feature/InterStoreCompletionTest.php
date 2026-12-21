<?php

namespace Tests\Feature;

use App\Models\InterStoreDocument;
use App\Models\MasterLookup;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Purchase;
use App\Models\Salesperson;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\BuildsInterStorePair;
use Tests\TestCase;

/** IST-018/019/022 and tenant isolation (IST-016): what the first cut left open. */
class InterStoreCompletionTest extends TestCase
{
    use BuildsInterStorePair;
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildPair('CMP');
        $this->linkPair();
    }

    public function test_snapshot_copies_mfg_and_expiry_from_the_sellers_batch_and_the_buyer_batch_keeps_them(): void
    {
        [, $document] = $this->sendInvoice(['mfg_date' => '2026-01-15', 'expiry_date' => '2029-06-30']);

        $line = $document->lines()->sole();
        $this->assertSame('2026-01-15', $line->mfg_date->toDateString());
        $this->assertSame('2029-06-30', $line->expiry_date->toDateString());

        $this->convert($document)->assertCreated();
        $batch = ProductBatch::where('store_id', $this->buyer->id)->where('batch_no', 'IDP-B1')->sole();
        $this->assertSame('2026-01-15', $batch->mfg_date->toDateString());
        $this->assertSame('2029-06-30', $batch->expiry_date->toDateString());
        $this->assertEquals(30, (float) $batch->mrp);
    }

    public function test_posting_merges_into_an_existing_buyer_batch_of_the_same_number(): void
    {
        [, $document] = $this->sendInvoice();
        $buyerProduct = Product::where('store_id', $this->buyer->id)->sole();
        ProductBatch::create([
            'store_id' => $this->buyer->id, 'product_id' => $buyerProduct->id, 'batch_no' => 'IDP-B1',
            'expiry_date' => '2029-06-30', 'stock_qty' => 40, 'mrp' => 30, 'selling_rate' => 25,
        ]);
        $buyerProduct->update(['current_stock' => 40]);

        $this->convert($document)->assertCreated();

        $this->assertSame(1, ProductBatch::where('store_id', $this->buyer->id)->where('batch_no', 'IDP-B1')->count());
        $this->assertEquals(150, (float) ProductBatch::where('store_id', $this->buyer->id)->where('batch_no', 'IDP-B1')->value('stock_qty'));
        $this->assertEquals(150, (float) $buyerProduct->fresh()->current_stock);
    }

    public function test_a_missing_expiry_is_kept_empty_not_invented(): void
    {
        [, $document] = $this->sendInvoice([]); // no seller batch row and no expiry on the line
        $this->assertNull($document->lines()->sole()->expiry_date);

        $this->assertContains($this->convert($document)->status(), [200, 201]);
        $this->assertSame(1, Purchase::count());
        $this->assertNull(\App\Models\ProductBatch::where('store_id', $this->buyer->id)->latest('id')->first()->expiry_date);
    }

    public function test_invoice_reads_carry_the_sent_status_and_target_store(): void
    {
        [$invoice] = $this->sendInvoice();
        $other = \App\Models\Invoice::create([
            'store_id' => $this->seller->id, 'invoice_number' => 'INV-IST-2', 'invoice_date' => '2026-12-12',
            'module_key' => 'billing', 'status' => 'issued', 'grand_total' => 10,
        ]);

        $show = $this->as($this->seller)->getJson("/api/invoices/{$invoice->id}")->assertOk();
        $show->assertJsonPath('inter_store_status', 'sent')->assertJsonPath('inter_store_to_store', $this->buyer->name);
        $this->assertNotNull($show->json('inter_store_document_id'));

        $list = collect($this->as($this->seller)->getJson('/api/invoices')->assertOk()->json('data'))->keyBy('id');
        $this->assertSame('sent', $list[$invoice->id]['inter_store_status']);
        $this->assertNull($list[$other->id]['inter_store_status']);

        // Send once: the second send answers with the same document.
        $again = $this->as($this->seller)->postJson("/api/invoices/{$invoice->id}/send-to-store", ['to_store_id' => $this->buyer->id]);
        $this->assertContains($again->status(), [200, 201]);
        $this->assertSame(1, InterStoreDocument::count());
    }

    public function test_a_restricted_line_needs_a_pharmacist_on_the_converted_purchase(): void
    {
        $h1 = MasterLookup::create(['store_id' => $this->buyer->id, 'type' => 'drug_schedule', 'code' => 'H1', 'name' => 'Schedule H1', 'config' => ['restricted' => true], 'is_active' => true]);
        [, $document] = $this->sendInvoice(buyerProductExtra: ['drug_schedule_id' => $h1->id, 'schedule_code' => 'H1']);

        $refused = $this->convert($document);
        $refused->assertStatus(422);
        $this->assertStringContainsString('PHARMACIST_CONFIRMATION_REQUIRED', $refused->getContent());
        $this->assertSame(0, Purchase::count());
        $this->assertEquals(0, (float) Product::where('store_id', $this->buyer->id)->value('current_stock'));

        $pharmacist = Salesperson::create([
            'store_id' => $this->buyer->id, 'name' => 'Dr. Ali', 'code' => 'SP-1', 'is_pharmacist' => true,
            'reg_no' => 'KPK-1', 'reg_valid_from' => '2019-06-01', 'reg_valid_until' => '2030-05-31', 'pin' => '4821', 'is_active' => true,
        ]);
        $this->convert($document, ['pharmacist_id' => $pharmacist->id, 'pharmacist_pin' => '4821'])->assertCreated();
        $this->assertSame('posted', $document->fresh()->status);
        $this->assertDatabaseHas('pharmacist_confirmations', ['store_id' => $this->buyer->id, 'document_type' => 'inter_store_purchase']);
    }

    public function test_a_store_outside_the_pair_sees_and_changes_nothing(): void
    {
        [, $document] = $this->sendInvoice();
        $third = Store::create(['name' => 'Third', 'code' => 'CMP-T', 'state_code' => '32', 'gstin' => '32AAACT3333C1Z7', 'is_active' => true]);

        $this->as($third)->getJson("/api/inter-store/documents/{$document->id}")->assertStatus(404);
        $this->as($third)->getJson("/api/inter-store/documents/{$document->id}/purchase-payload")->assertStatus(404);
        $this->as($third)->postJson("/api/inter-store/documents/{$document->id}/decide", ['decision' => 'accept_all'])->assertStatus(404);
        $this->assertSame([], $this->as($third)->getJson('/api/inter-store/documents?direction=incoming')->assertOk()->json('documents') ?? []);
        $this->as($third)->postJson("/api/inter-store/documents/{$document->id}/post-return", ['return_id' => 1])->assertStatus(404);
    }
}
