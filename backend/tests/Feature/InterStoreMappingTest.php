<?php

namespace Tests\Feature;

use App\Models\Product;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\BuildsInterStorePair;
use Tests\TestCase;

/** IST-006 (auto-accept pairs resolve at send): a seller line finds the buyer's product by barcode, by HSN and name, or by hand — in that order. */
class InterStoreMappingTest extends TestCase
{
    use BuildsInterStorePair;
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildPair('MAP');
        $this->linkPair(['auto_accept' => true]);
    }

    private function line(\App\Models\InterStoreDocument $document): \App\Models\InterStoreDocumentLine
    {
        return $document->lines()->sole()->fresh();
    }

    public function test_barcode_match_is_found_on_first_open_and_remembered(): void
    {
        [, $document] = $this->sendInvoice();
        $buyerProduct = Product::where('store_id', $this->buyer->id)->sole();

        $this->as($this->buyer)->getJson("/api/inter-store/documents/{$document->id}")->assertOk();

        $line = $this->line($document);
        $this->assertSame($buyerProduct->id, (int) $line->buyer_product_id);
        $this->assertSame('barcode', $line->mapping_source);
        $this->assertDatabaseHas('transfer_product_mappings', [
            'from_store_id' => $this->seller->id, 'to_store_id' => $this->buyer->id, 'dest_product_id' => $buyerProduct->id,
        ]);
    }

    public function test_hsn_and_name_find_a_product_whose_barcode_differs(): void
    {
        [, $document] = $this->sendInvoice(['mfg_date' => '2026-01-15', 'expiry_date' => '2029-06-30'], true, ['barcode' => '8909999999999']);
        $buyerProduct = Product::where('store_id', $this->buyer->id)->sole();

        $this->as($this->buyer)->getJson("/api/inter-store/documents/{$document->id}")->assertOk();

        $line = $this->line($document);
        $this->assertSame($buyerProduct->id, (int) $line->buyer_product_id);
        $this->assertSame('hsn_name', $line->mapping_source);
    }

    public function test_nothing_matching_stays_unmapped_until_a_person_maps_it(): void
    {
        [, $document] = $this->sendInvoice(['mfg_date' => '2026-01-15', 'expiry_date' => '2029-06-30'], true, ['barcode' => '8909999999999', 'name' => 'Something Else']);
        $buyerProduct = Product::where('store_id', $this->buyer->id)->sole();

        $this->as($this->buyer)->getJson("/api/inter-store/documents/{$document->id}")->assertOk();
        $this->assertNull($this->line($document)->buyer_product_id);

        $this->as($this->buyer)->postJson("/api/inter-store/documents/{$document->id}/decide", ['decision' => 'accept_all'])->assertStatus(422);

        $lineId = $this->line($document)->id;
        $this->as($this->buyer)->postJson("/api/inter-store/documents/{$document->id}/map", [
            'lines' => [['line_id' => $lineId, 'buyer_product_id' => $buyerProduct->id]],
        ])->assertOk();

        $this->assertSame('manual', $this->line($document)->mapping_source);
        $this->as($this->buyer)->postJson("/api/inter-store/documents/{$document->id}/decide", ['decision' => 'accept_all'])->assertOk();
    }
}
