<?php

namespace Tests\Support;

use App\Models\InterStoreDocument;
use App\Models\Invoice;
use App\Models\InvoiceItem;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Models\StoreTradingLink;
use App\Models\User;
use App\Services\Trading\StoreTradingLinkService;

/**
 * A linked seller/buyer pair with one sent invoice (10 packs + 1 free of 10,
 * ₹25 less 10% = ₹225 taxable, 12% GST, ₹252). Shared by the IST feature tests.
 */
trait BuildsInterStorePair
{
    protected Store $seller;
    protected Store $buyer;
    protected User $superAdmin;

    protected function buildPair(string $tag, array $buyerOverrides = []): void
    {
        $this->seller = Store::create(['name' => "Seller $tag", 'code' => "$tag-S", 'state_code' => '32', 'gstin' => '32AAACS1111A1Z5', 'is_active' => true]);
        $this->buyer = Store::create(array_merge(['name' => "Buyer $tag", 'code' => "$tag-B", 'state_code' => '32', 'gstin' => '32AAACB2222B1Z6', 'is_active' => true], $buyerOverrides));
        $this->superAdmin = User::create([
            'name' => 'Super Admin',
            'email' => strtolower($tag) . '@ist.in',
            'password' => bcrypt('password123'),
            'role' => 'super_admin',
            'store_id' => null,
        ]);
    }

    protected function linkPair(array $settings = []): StoreTradingLink
    {
        return app(StoreTradingLinkService::class)->link($this->seller->id, $this->buyer->id, $settings, $this->superAdmin);
    }

    protected function makeProduct(Store $store, int $upp = 10, array $extra = []): Product
    {
        return Product::create(array_merge([
            'store_id' => $store->id,
            'name' => 'QA Paracetamol 650mg',
            'barcode' => '8901000000011',
            'hsn_sac_code' => '30049099',
            'mrp' => 30,
            'sel_rate' => 25,
            'gst_percent' => 12,
            'units_per_pack' => $upp,
            'current_stock' => $store->id === $this->seller->id ? 500 : 0,
        ], $extra));
    }

    protected function as(Store $store): static
    {
        return $this->actingAs($this->superAdmin, 'sanctum')->withHeaders(['X-Store-Id' => (string) $store->id]);
    }

    /** @return array{0:Invoice,1:InterStoreDocument} */
    protected function sendInvoice(array $sellerBatch = ['mfg_date' => '2026-01-15', 'expiry_date' => '2029-06-30'], bool $withBuyerProduct = true, array $buyerProductExtra = []): array
    {
        $sellerProduct = $this->makeProduct($this->seller);
        if ($withBuyerProduct) {
            $this->makeProduct($this->buyer, 10, $buyerProductExtra);
        }
        if ($sellerBatch !== []) {
            ProductBatch::create(array_merge([
                'store_id' => $this->seller->id,
                'product_id' => $sellerProduct->id,
                'batch_no' => 'IDP-B1',
                'stock_qty' => 500,
                'mrp' => 30,
                'selling_rate' => 25,
            ], $sellerBatch));
        }

        $invoice = Invoice::create([
            'store_id' => $this->seller->id,
            'invoice_number' => 'INV-IST-1',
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
        ]);
        InvoiceItem::create([
            'invoice_id' => $invoice->id,
            'product_id' => $sellerProduct->id,
            'product_name' => $sellerProduct->name,
            'batch_no' => 'IDP-B1',
            'expiry_date' => $sellerBatch['expiry_date'] ?? null,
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

        $this->as($this->seller)
            ->postJson("/api/invoices/{$invoice->id}/send-to-store", ['to_store_id' => $this->buyer->id])
            ->assertCreated();

        return [$invoice, InterStoreDocument::sole()];
    }

    /** Accept, fetch the prefill and post it as the buyer. */
    protected function convert(InterStoreDocument $document, array $overrides = []): \Illuminate\Testing\TestResponse
    {
        $this->as($this->buyer)->postJson("/api/inter-store/documents/{$document->id}/decide", ['decision' => 'accept_all'])->assertOk();
        $payload = $this->as($this->buyer)->getJson("/api/inter-store/documents/{$document->id}/purchase-payload")->assertOk()->json();

        $lines = array_map(fn ($l) => array_intersect_key($l, array_flip([
            'product_id', 'product_name', 'hsn_code', 'batch_no', 'expiry_date', 'mfg_date', 'pack_qty', 'loose_qty', 'free_qty',
            'free_loose_qty', 'units_per_pack', 'purchase_rate', 'mrp', 'selling_rate', 'gst_percent', 'discount_type',
            'discount_percent', 'discount_amount',
        ])), $payload['lines']);

        return $this->as($this->buyer)->postJson('/api/purchases', array_merge([
            'supplier_id' => $document->link->buyer_party_id,
            'supplier_name' => $this->seller->name,
            'supplier_gstin' => $this->seller->gstin,
            'invoice_number' => $payload['invoice_number'],
            'invoice_date' => $payload['invoice_date'],
            'place_of_supply' => $payload['place_of_supply'],
            'lines' => $lines,
            'inter_store_document_id' => $document->id,
        ], $overrides));
    }
}
