<?php

namespace Tests\Feature;

use App\Models\Party;
use App\Models\Product;
use App\Models\Purchase;
use App\Models\PurchaseItem;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T3.4 / ONL-001 — the inward book a counter reads is the store's.
 *
 * The purchase screen listed the bills typed on its own machine and merged the store's page under
 * them, so a bill entered at another counter could be duplicated or missed, a single bill opened
 * from a copy of its lines the device kept, and the "last bought at" hint came from the bills this
 * till happened to remember. Every read here answers from the store's `purchases`/`purchase_items`
 * rows, scoped to the counter's own store by its token (R12).
 */
class TillPurchaseReadTest extends TestCase
{
    use RefreshDatabase;

    private Store $storeA;
    private Store $storeB;
    private Party $devi;
    private Party $apex;
    private Product $paracetamol;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->storeB = Store::create(['name' => 'Store B', 'code' => 'STB', 'state_code' => '29', 'is_active' => true]);
        $this->storeA = Store::create(['name' => 'Store A', 'code' => 'STA', 'store_type' => 'pharmacy', 'state_code' => '32', 'is_active' => true]);

        $this->devi = Party::create([
            'store_id' => $this->storeA->id, 'type' => 'supplier', 'name' => 'Devi Pharma',
            'phone' => '9999000101', 'is_active' => true,
        ]);
        $this->apex = Party::create([
            'store_id' => $this->storeA->id, 'type' => 'supplier', 'name' => 'Apex Healthcare',
            'external_id' => 'sup_apex_ext', 'phone' => '9999000102', 'is_active' => true,
        ]);
        $this->paracetamol = Product::create([
            'store_id' => $this->storeA->id, 'name' => 'Paracetamol 650 Tablet', 'external_id' => 'prod_paracetamol',
            'hsn_sac_code' => '30049099', 'current_stock' => 0, 'mrp' => 30.00, 'sel_rate' => 28.00,
            'gst_percent' => 12.00, 'units_per_pack' => 10, 'is_active' => true,
        ]);
    }

    private function till(): static
    {
        return $this->withHeaders(['X-Store-Id' => (string) $this->storeA->id]);
    }

    /** @return array<string, mixed> the line the store filed for the product */
    private function line(array $overrides = []): array
    {
        return array_merge([
            'product_id' => $this->paracetamol->external_id,
            'product_name' => $this->paracetamol->name,
            'hsn_code' => '30049099',
            'batch_no' => 'PC-77',
            'expiry_date' => '2027-10-31',
            'pack_qty' => 5,
            'loose_qty' => 0,
            'units_per_pack' => 10,
            'purchase_rate' => 30,
            'mrp' => 33,
            'selling_rate' => 31,
            'discount_type' => 'percent',
            'discount_percent' => 5,
            'gst_percent' => 12,
        ], $overrides);
    }

    /** Files a bill through the door the till uses, so the read is proved on posted rows. */
    private function inward(string $key, string $supplierInvoice, string $date, array $lineOverrides = [], ?int $supplierId = null): Purchase
    {
        $response = $this->till()->postJson('/api/purchases', [
            'external_id' => $key,
            'supplier_id' => $supplierId ?? $this->devi->id,
            'supplier_name' => $supplierId === null ? 'Devi Pharma' : Party::find($supplierId)->name,
            'invoice_number' => $supplierInvoice,
            'invoice_date' => $date,
            'lines' => [$this->line($lineOverrides)],
        ]);

        $response->assertStatus(201);

        return Purchase::with(['items', 'charges'])->findOrFail($response->json('purchase.id'));
    }

    public function test_a_bill_files_open_by_the_key_the_till_holds(): void
    {
        $bill = $this->inward('pb_read_1', 'DP-991', '2026-11-23');

        // The till only ever knows the id it filed the bill under; the panel names the numeric row.
        $byKey = $this->till()->getJson('/api/purchases/pb_read_1')->assertStatus(200);
        $byId = $this->till()->getJson('/api/purchases/' . $bill->id)->assertStatus(200);

        foreach ([$byKey, $byId] as $response) {
            $data = $response->json('data');
            $this->assertSame($bill->id, (int) $data['id']);
            $this->assertSame($bill->document_number, $data['document_number']);
            $this->assertNotSame('', (string) $data['document_number']);
            $this->assertSame('DP-991', $data['supplier_invoice_no']);
            $this->assertSame('Devi Pharma', $data['supplier_name']);
            $this->assertSame(round((float) $bill->grand_total, 2), round((float) $data['grand_total'], 2));
            $this->assertCount(1, $data['items']);
            $this->assertSame('Paracetamol 650 Tablet', $data['items'][0]['product_name']);
            $this->assertSame(30.0, (float) $data['items'][0]['purchase_rate']);
            $this->assertSame($bill->store_id, (int) $data['store_id']);
        }
    }

    public function test_a_bill_of_another_store_is_not_this_tills_to_open(): void
    {
        $foreign = Purchase::create([
            'store_id' => $this->storeB->id,
            'external_id' => 'pb_foreign',
            'supplier_name' => 'Rival Distributors',
            'invoice_number' => 'RV-1',
            'supplier_invoice_no' => 'RV-1',
            'invoice_date' => '2026-11-20',
            'module_key' => 'purchase',
            'subtotal' => 500,
            'tax_total' => 0,
            'grand_total' => 500,
            'paid_amount' => 0,
            'status' => 'received',
        ]);
        PurchaseItem::create([
            'purchase_id' => $foreign->id,
            'product_id' => $this->paracetamol->id,
            'product_name' => 'Paracetamol 650 Tablet',
            'batch_no' => 'X-1',
            'pack_qty' => 1,
            'units_per_pack' => 10,
            'purchase_rate' => 50,
            'gst_percent' => 12,
            'total_amount' => 560,
        ]);

        $this->till()->getJson('/api/purchases/' . $foreign->id)->assertStatus(404);
        $this->till()->getJson('/api/purchases/pb_foreign')->assertStatus(404);

        // A store that never filed the bill has no last-inward line for its product either.
        $empty = $this->withHeaders(['X-Store-Id' => (string) $this->storeB->id])
            ->getJson('/api/till/purchases/last-inward?product_id=' . $this->paracetamol->id);
        $empty->assertStatus(200);
        $this->assertNull($empty->json('last'));
    }

    public function test_the_last_inward_line_of_a_product_is_the_stores_newest_bill(): void
    {
        $this->inward('pb_old', 'DP-900', '2026-09-05', ['purchase_rate' => 24]);
        $newest = $this->inward('pb_new', 'DP-992', '2026-11-20', ['purchase_rate' => 34, 'batch_no' => 'PC-90']);

        $cancelled = $this->inward('pb_void', 'DP-993', '2026-11-28', ['purchase_rate' => 99]);
        $this->till()->postJson('/api/purchases/pb_void/cancel', ['reason' => 'Wrong shipment'])->assertStatus(200);

        $response = $this->till()->getJson('/api/till/purchases/last-inward?product_id=' . $this->paracetamol->external_id)
            ->assertStatus(200);

        $this->assertSame('pb_new', $response->json('last.external_id'));
        $this->assertSame($newest->id, (int) $response->json('last.purchase_id'));
        $this->assertSame($newest->document_number, $response->json('last.purchase_number'));
        $this->assertSame('DP-992', $response->json('last.supplier_invoice_no'));
        $this->assertSame('2026-11-20', $response->json('last.purchase_date'));
        $this->assertSame(34.0, (float) $response->json('last.purchase_rate'));
        $this->assertSame('PC-90', $response->json('last.batch_no'));
        $this->assertSame(10, (int) $response->json('last.units_per_pack'));
        $this->assertSame(12.0, (float) $response->json('last.gst_percent'));
        $this->assertSame(5.0, (float) $response->json('last.discount_percent'));
        $this->assertSame(33.0, (float) $response->json('last.mrp'));
        $this->assertSame(31.0, (float) $response->json('last.selling_rate'));
        $this->assertSame('30049099', $response->json('last.hsn_code'));
        $this->assertSame('Devi Pharma', $response->json('last.supplier_name'));

        // A cancelled bill is not a price the store paid, and a product nobody bought has no hint.
        $none = $this->till()->getJson('/api/till/purchases/last-inward?product_id=prod_never_bought')->assertStatus(200);
        $this->assertNull($none->json('last'));
    }

    public function test_the_hint_narrows_to_the_supplier_the_cashier_picked(): void
    {
        $this->inward('pb_devi', 'DP-994', '2026-11-25', ['purchase_rate' => 36]);
        $this->inward('pb_apex', 'AX-77', '2026-11-26', ['purchase_rate' => 27], $this->apex->id);

        $devi = $this->till()->getJson('/api/till/purchases/last-inward?product_id=' . $this->paracetamol->id
            . '&supplier_id=' . $this->devi->id)->assertStatus(200);
        $this->assertSame('pb_devi', $devi->json('last.external_id'));
        $this->assertSame(36.0, (float) $devi->json('last.purchase_rate'));

        // A supplier the till holds by its own key still narrows the read.
        $apex = $this->till()->getJson('/api/till/purchases/last-inward?product_id=' . $this->paracetamol->id
            . '&supplier_id=sup_apex_ext')->assertStatus(200);
        $this->assertSame('pb_apex', $apex->json('last.external_id'));

        $stranger = $this->till()->getJson('/api/till/purchases/last-inward?product_id=' . $this->paracetamol->id
            . '&supplier_id=sup_nobody')->assertStatus(200);
        $this->assertNull($stranger->json('last'));
    }

    public function test_a_return_and_an_order_are_not_inward_prices(): void
    {
        $this->inward('pb_only', 'DP-995', '2026-11-10', ['purchase_rate' => 40]);

        // A newer debit note and a newer order name this product but were never bought at that rate.
        $note = Purchase::create([
            'store_id' => $this->storeA->id, 'external_id' => 'prn_1', 'supplier_id' => $this->devi->id,
            'supplier_name' => 'Devi Pharma', 'invoice_number' => 'DN-1', 'supplier_invoice_no' => 'DN-1',
            'invoice_date' => '2026-11-30', 'module_key' => 'purchase_return', 'subtotal' => 100,
            'tax_total' => 0, 'grand_total' => 100, 'paid_amount' => 0, 'status' => 'received',
        ]);
        PurchaseItem::create([
            'purchase_id' => $note->id, 'product_id' => $this->paracetamol->id,
            'product_name' => $this->paracetamol->name, 'batch_no' => 'PC-77', 'pack_qty' => 1,
            'units_per_pack' => 10, 'purchase_rate' => 1, 'gst_percent' => 12, 'total_amount' => 1,
        ]);

        $response = $this->till()->getJson('/api/till/purchases/last-inward?product_id=' . $this->paracetamol->id)
            ->assertStatus(200);
        $this->assertSame('pb_only', $response->json('last.external_id'));
        $this->assertSame(40.0, (float) $response->json('last.purchase_rate'));
    }

    public function test_the_register_narrows_so_a_duplicate_supplier_bill_is_seen_across_counters(): void
    {
        $this->inward('pb_dup_a', 'DP-DUP', '2026-11-01');
        $this->inward('pb_other', 'AX-DUP', '2026-11-02', [], $this->apex->id);
        Purchase::create([
            'store_id' => $this->storeA->id, 'external_id' => 'pb_cancel', 'supplier_id' => $this->devi->id,
            'supplier_name' => 'Devi Pharma', 'invoice_number' => 'DP-DUP', 'supplier_invoice_no' => 'DP-DUP',
            'invoice_date' => '2026-11-05', 'module_key' => 'purchase', 'subtotal' => 10, 'tax_total' => 0,
            'grand_total' => 10, 'paid_amount' => 0, 'status' => 'cancelled',
        ]);

        $response = $this->till()->getJson('/api/purchases?module=purchases&search=DP-DUP&supplier_id=' . $this->devi->id)
            ->assertStatus(200);

        // The store answers its whole book, void included — the till's duplicate rule is the one
        // that reads `status`, so a cancelled bill cannot block a re-entry forever.
        $rows = array_map(
            fn (array $row) => [$row['external_id'], $row['supplier_invoice_no'], $row['status']],
            $response->json('data')
        );
        $this->assertSame([['pb_cancel', 'DP-DUP', 'cancelled'], ['pb_dup_a', 'DP-DUP', 'received']], $rows);

        // The same ask from another store sees nothing of this book.
        $elsewhere = $this->withHeaders(['X-Store-Id' => (string) $this->storeB->id])
            ->getJson('/api/purchases?module=purchases&search=DP-DUP')->assertStatus(200);
        $this->assertSame([], $elsewhere->json('data'));
    }

    public function test_the_register_narrows_on_the_supplier_key_the_till_holds(): void
    {
        $this->inward('pb_s1', 'ZX-77', '2026-11-01');
        $this->inward('pb_s2', 'AX-77', '2026-11-02', [], $this->apex->id);

        // Two suppliers sharing an invoice number is the case the duplicate check must not blur, and
        // the till only ever knows the party by the id it stores locally.
        $byKey = $this->till()->getJson('/api/purchases?module=purchases&search=ZX-77&supplier_id=sup_apex_ext')
            ->assertStatus(200);
        $this->assertSame([], $byKey->json('data'), 'Apex never filed the Devi bill.');

        $byNumber = $this->till()->getJson('/api/purchases?module=purchases&search=-77&supplier_id=' . $this->apex->id)
            ->assertStatus(200);
        $this->assertSame(['pb_s2'], array_column($byNumber->json('data'), 'external_id'));

        $stranger = $this->till()->getJson('/api/purchases?module=purchases&search=-77&supplier_id=sup_nobody')
            ->assertStatus(200);
        $this->assertSame([], $stranger->json('data'), 'A supplier this store has no row for has no bills here.');
    }
}
