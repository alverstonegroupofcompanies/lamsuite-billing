<?php

namespace Tests\Feature;

use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\MasterLookup;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Salesperson;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T3.1 / ONL-013 — the counter reads its masters from the store server.
 *
 * Every one of these lists used to be answered by the till's own database, so a
 * product edited in the panel, a new unit or a batch received elsewhere reached a
 * counter only when it next pulled. The doors here are the replacement, and the
 * rule that makes them safe is that the store comes from the counter's token and
 * from nowhere else: a query string must not be able to read another branch's
 * catalogue or price list.
 */
class TillMasterReadTest extends TestCase
{
    use RefreshDatabase;

    private Store $storeA;
    private Store $storeB;
    private string $token;

    protected function setUp(): void
    {
        parent::setUp();

        // B first so "the first store" is never the right answer.
        $this->storeB = Store::create(['name' => 'Store B', 'code' => 'STB', 'state_code' => '29', 'is_active' => true]);
        $this->storeA = Store::create(['name' => 'Store A', 'code' => 'STA', 'state_code' => '32', 'is_active' => true]);

        $counter = Counter::create(['store_id' => $this->storeA->id, 'counter_code' => 'C01', 'counter_name' => 'A Front']);
        $issued = ActivationKey::generateForCounter($counter);
        $this->token = $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'],
            'device_uuid' => 'masters-probe-device',
        ])->assertOk()->json('device_token');
    }

    private function asCounter(): array
    {
        return ['X-Device-Token' => $this->token];
    }

    private function product(Store $store, string $name, array $over = []): Product
    {
        return Product::create(array_merge([
            'store_id' => $store->id,
            'barcode' => 'BC-' . $store->id . '-' . $name,
            'name' => $name,
            'mrp' => 100,
            'sel_rate' => 90,
            'gst_percent' => 12,
            'units_per_pack' => 10,
            'is_active' => true,
        ], $over));
    }

    public function test_products_come_back_with_the_fields_the_till_prints_and_prices_with(): void
    {
        $this->product($this->storeA, 'Dolo 650', [
            'unit_name' => 'Strip',
            'sub_unit_name' => 'Tablet',
            'precision' => 0,
            'allow_loose_sale' => true,
            'loose_selling_rate' => 11,
            'loose_mrp' => 12,
            'strength' => '650mg',
            'secondary_barcodes' => ['8901', '8902'],
        ]);

        $rows = $this->getJson('/api/till/masters/products', $this->asCounter())
            ->assertOk()
            ->assertJsonPath('success', true)
            ->json('products');

        $this->assertCount(1, $rows);
        $row = $rows[0];
        // Nothing the till needs a row for may be missing: a product that comes back
        // without its unit cannot be sold in packs, and one without the loose rate
        // cannot be split — both silently change the money on the bill.
        foreach (['id', 'name', 'barcode', 'mrp', 'sel_rate', 'gst_percent', 'units_per_pack',
                  'unit_name', 'sub_unit_name', 'precision', 'allow_loose_sale',
                  'loose_selling_rate', 'loose_mrp', 'strength', 'secondary_barcodes'] as $field) {
            $this->assertArrayHasKey($field, $row, "the product list lost {$field}");
        }
        $this->assertSame('Strip', $row['unit_name']);
        $this->assertSame(['8901', '8902'], $row['secondary_barcodes']);
        $this->assertArrayHasKey('took_ms', $this->getJson('/api/till/masters/products', $this->asCounter())->json());
    }

    public function test_a_counter_never_sees_another_store_rows(): void
    {
        $this->product($this->storeA, 'Store A Only');
        $this->product($this->storeB, 'Store B Only');
        Party::create(['store_id' => $this->storeB->id, 'type' => 'customer', 'name' => 'B Customer']);
        Party::create(['store_id' => $this->storeA->id, 'type' => 'customer', 'name' => 'A Customer']);
        MasterLookup::create(['store_id' => $this->storeB->id, 'type' => 'unit', 'name' => 'B Only Unit']);

        $names = collect($this->getJson('/api/till/masters/products', $this->asCounter())->json('products'))
            ->pluck('name')->all();
        $this->assertContains('Store A Only', $names);
        $this->assertNotContains('Store B Only', $names);

        // The store cannot be named by the request either: the device guard
        // refuses a call that asks for another branch's catalogue.
        $this->getJson('/api/till/masters/products?store_id=' . $this->storeB->id, $this->asCounter())
            ->assertStatus(403);

        $parties = collect($this->getJson('/api/till/masters/parties?type=customer', $this->asCounter())->json('parties'))
            ->pluck('name')->all();
        $this->assertSame(['A Customer'], $parties);
    }

    public function test_a_query_narrows_the_same_list_the_till_reads(): void
    {
        $this->product($this->storeA, 'Dolo 650 Tablet', ['barcode' => '890123']);
        $this->product($this->storeA, 'Panadol');

        $hits = $this->getJson('/api/till/masters/products?q=dolo', $this->asCounter())
            ->assertOk()
            ->json('products');

        $this->assertCount(1, $hits);
        $this->assertSame('Dolo 650 Tablet', $hits[0]['name']);
        // The stock signal the POS needs without loading every batch.
        $this->assertArrayHasKey('batches_in_stock', $hits[0]);
    }

    public function test_the_masters_screen_searches_the_middle_of_a_name_and_pages_without_gaps(): void
    {
        foreach (['A', 'B', 'C'] as $code) {
            $this->product($this->storeA, 'Same Name TAB', ['barcode' => "DUP-{$code}"]);
        }
        $this->product($this->storeA, 'Glove Box', ['hsn_sac_code' => '40151900', 'secondary_barcodes' => ['77001234']]);
        $this->product($this->storeB, 'Other Store TAB');

        $ids = [];
        foreach ([1, 2] as $page) {
            $body = $this->getJson("/api/till/masters/products?q=name+tab&match=contains&page={$page}&page_size=2", $this->asCounter())
                ->assertOk()
                ->assertJsonPath('total_count', 3)
                ->json('products');
            $ids = array_merge($ids, array_column($body, 'id'));
        }
        $this->assertCount(3, array_unique($ids));

        foreach (['401519', '001234'] as $term) {
            $this->getJson("/api/till/masters/products?q={$term}&match=contains", $this->asCounter())
                ->assertJsonPath('total_count', 1)
                ->assertJsonPath('products.0.name', 'Glove Box');
        }

        // Without `match`, the counter's type-ahead is still a prefix.
        $this->getJson('/api/till/masters/products?q=tab', $this->asCounter())->assertJsonPath('total_count', 0);
    }

    public function test_a_scanned_barcode_is_matched_on_the_server(): void
    {
        $this->product($this->storeA, 'Dolo 650 Tablet', ['barcode' => '8901234567890']);
        $this->product($this->storeA, 'Crocin Tablet', ['barcode' => '8909876543210', 'secondary_barcodes' => ['8905550001112']]);
        $this->product($this->storeA, 'Panadol');

        // A scanner gives the whole code, so the till asks for that and not a prefix.
        $primary = $this->getJson('/api/till/masters/products?barcode=8901234567890', $this->asCounter())
            ->assertOk()
            ->json('products');
        $this->assertSame(['Dolo 650 Tablet'], array_column($primary, 'name'));

        $secondary = $this->getJson('/api/till/masters/products?barcode=8905550001112', $this->asCounter())
            ->assertOk()
            ->json('products');
        $this->assertSame(['Crocin Tablet'], array_column($secondary, 'name'));

        // A code held nowhere returns an empty list, not every product.
        $this->assertSame([], $this->getJson('/api/till/masters/products?barcode=0000', $this->asCounter())->json('products'));
    }

    public function test_lookups_are_scoped_and_self_seeding(): void
    {
        MasterLookup::create(['store_id' => $this->storeA->id, 'type' => 'unit', 'name' => 'Vial', 'code' => 'VIL', 'config' => ['precision' => 2]]);

        $units = $this->getJson('/api/till/masters/lookups?type=unit', $this->asCounter())
            ->assertOk()
            ->assertJsonPath('success', true)
            ->json('lookups');

        $this->assertSame('Vial', $units[0]['name']);
        $this->assertSame('VIL', $units[0]['code']);
        $this->assertSame(['precision' => 2], $units[0]['config']);
        // A store with no charge heads gets its defaults, so the POS grid is never empty.
        $heads = $this->getJson('/api/till/masters/lookups?type=charge_head', $this->asCounter())->json('lookups');
        $this->assertNotEmpty($heads);
        $this->assertContains('Freight', array_column($heads, 'name'));
        $this->assertEmpty(array_filter($heads, fn ($h) => (int) $h['store_id'] !== $this->storeA->id));
    }

    public function test_a_unit_is_created_and_deleted_on_the_server_for_the_counters_store(): void
    {
        $created = $this->postJson('/api/till/masters/lookups', [
            'type' => 'unit',
            'name' => 'Dropper',
            'code' => 'DRP',
            'config' => ['precision' => 1],
        ], array_merge($this->asCounter(), ['X-Idempotency-Key' => 'unit-create-1']))->assertCreated();

        $id = (int) $created->json('id');
        $this->assertSame($this->storeA->id, (int) MasterLookup::find($id)->store_id);

        $this->deleteJson('/api/till/masters/lookups/' . $id, [], array_merge($this->asCounter(), ['X-Idempotency-Key' => 'unit-delete-1']))
            ->assertOk();
        $this->assertNull(MasterLookup::find($id));
    }

    public function test_a_product_the_till_creates_keeps_the_fields_the_till_bills_with(): void
    {
        $reply = $this->postJson('/api/products', [
            'barcode' => '8907770001112',
            'name' => 'Arphacold 650 Tablet',
            'mrp' => 45.5,
            'sel_rate' => 42,
            'gst_percent' => 12,
            'units_per_pack' => 10,
            'strength' => '650 mg',
            'unit_name' => 'Strip',
            'sub_unit_name' => 'Tablet',
            'precision' => 0,
            'allow_loose_sale' => true,
            'loose_selling_rate' => 4.6,
            'loose_mrp' => 5,
            'secondary_barcodes' => ['8907770001113'],
        ], $this->asCounter())->assertCreated()->json();

        $this->assertSame('650 mg', $reply['strength']);
        $this->assertSame('Strip', $reply['unit_name']);
        $this->assertSame('Tablet', $reply['sub_unit_name']);
        $this->assertSame(['8907770001113'], $reply['secondary_barcodes']);
        $this->assertSame($this->storeA->id, (int) Product::find($reply['id'])->store_id);

        // The row the counter reads back is the row it wrote, not a stripped one.
        $listed = $this->getJson('/api/till/masters/products?barcode=8907770001112', $this->asCounter())
            ->assertOk()
            ->json('products');
        $this->assertSame('650 mg', $listed[0]['strength']);
        $this->assertEqualsWithDelta(4.6, (float) $listed[0]['loose_selling_rate'], 0.001);
    }

    public function test_a_write_without_a_key_is_refused(): void
    {
        $this->autoIdempotencyKey = false;

        $this->postJson('/api/till/masters/lookups', ['type' => 'unit', 'name' => 'Ampoule'], $this->asCounter())
            ->assertStatus(422)
            ->assertJsonPath('code', 'IDEMPOTENCY_KEY_REQUIRED');

        $this->assertNull(MasterLookup::where('name', 'Ampoule')->first());
    }

    public function test_a_unit_assigned_to_products_is_not_deleted_until_its_products_move(): void
    {
        $vial = MasterLookup::create(['store_id' => $this->storeA->id, 'type' => 'unit', 'name' => 'Vial', 'code' => 'VIL']);
        $box = MasterLookup::create(['store_id' => $this->storeA->id, 'type' => 'unit', 'name' => 'Box', 'code' => 'BOX']);
        $alpha = $this->product($this->storeA, 'Inj Alpha', ['unit_name' => 'Vial', 'sub_unit_name' => 'Vial']);

        $refusal = $this->deleteJson('/api/till/masters/lookups/' . $vial->id, [], array_merge($this->asCounter(), ['X-Idempotency-Key' => 'unit-guard-1']))
            ->assertStatus(409)
            ->assertJsonPath('reassignment_required', true)
            ->json();

        $this->assertSame(['Inj Alpha'], $refusal['referencing_products']);
        $this->assertContains('Box', array_column($refusal['candidate_units'], 'name'));
        $this->assertNotNull(MasterLookup::find($vial->id));

        $this->deleteJson('/api/till/masters/lookups/' . $vial->id, ['reassign_to' => $box->id], array_merge($this->asCounter(), ['X-Idempotency-Key' => 'unit-move-1']))
            ->assertOk()
            ->assertJsonPath('reassigned_count', 1);

        $this->assertNull(MasterLookup::find($vial->id));
        // Every label moved: a product left naming the deleted unit would keep
        // printing it on the bill.
        $this->assertSame('Box', $alpha->fresh()->unit_name);
        $this->assertSame('Box', $alpha->fresh()->sub_unit_name);
    }

    public function test_the_till_can_ask_who_uses_a_master_before_it_deletes_it(): void
    {
        $vial = MasterLookup::create(['store_id' => $this->storeA->id, 'type' => 'unit', 'name' => 'Vial', 'code' => 'VIL']);
        MasterLookup::create(['store_id' => $this->storeA->id, 'type' => 'unit', 'name' => 'Box', 'code' => 'BOX']);
        $this->product($this->storeA, 'Inj Alpha', ['unit_name' => 'Vial']);
        $head = MasterLookup::create(['store_id' => $this->storeA->id, 'type' => 'charge_head', 'name' => 'Old Freight', 'code' => 'OLDFR']);
        MasterLookup::create(['store_id' => $this->storeB->id, 'type' => 'unit', 'name' => 'B Only']);

        $units = $this->getJson('/api/till/masters/lookups/' . $vial->id . '/references', $this->asCounter())
            ->assertOk()
            ->json();
        $this->assertSame(['Inj Alpha'], $units['references']);
        $this->assertContains('Box', array_column($units['candidates'], 'name'));

        $heads = $this->getJson('/api/till/masters/lookups/' . $head->id . '/references', $this->asCounter())
            ->assertOk()
            ->json();
        $this->assertSame([], $heads['references']);

        // Another store's row is not readable through this door.
        $other = MasterLookup::where('store_id', $this->storeB->id)->firstOrFail();
        $this->getJson('/api/till/masters/lookups/' . $other->id . '/references', $this->asCounter())
            ->assertNotFound();
    }

    public function test_batches_of_one_product_and_the_parties_of_one_type(): void
    {
        $product = $this->product($this->storeA, 'Crocin');
        $other = $this->product($this->storeA, 'Moov');
        ProductBatch::create(['store_id' => $this->storeA->id, 'product_id' => $product->id, 'batch_no' => 'B-1', 'expiry_date' => '2027-01-01', 'stock_qty' => 40, 'mrp' => 20, 'selling_rate' => 18]);
        ProductBatch::create(['store_id' => $this->storeA->id, 'product_id' => $other->id, 'batch_no' => 'B-2', 'expiry_date' => '2027-02-01', 'stock_qty' => 5, 'mrp' => 30, 'selling_rate' => 27]);
        Party::create(['store_id' => $this->storeA->id, 'type' => 'supplier', 'name' => 'Amazon Pharma']);
        Party::create(['store_id' => $this->storeA->id, 'type' => 'customer', 'name' => 'Ravi']);
        Salesperson::create(['store_id' => $this->storeA->id, 'name' => 'Asha', 'code' => 'SP1', 'is_active' => true]);

        $batches = $this->getJson('/api/till/masters/batches?product_id=' . $product->id, $this->asCounter())
            ->assertOk()
            ->json('batches');
        $this->assertSame(['B-1'], array_column($batches, 'batch_no'));
        $this->assertArrayHasKey('stock_qty', $batches[0]);

        $suppliers = $this->getJson('/api/till/masters/parties?type=supplier', $this->asCounter())->json('parties');
        $this->assertSame(['Amazon Pharma'], array_column($suppliers, 'name'));

        $people = $this->getJson('/api/till/masters/salespeople', $this->asCounter())->assertOk()->json('salespeople');
        $this->assertSame(['Asha'], array_column($people, 'name'));
        // A PIN is never part of a master read.
        $this->assertArrayNotHasKey('pin', $people[0]);
    }

    private function party(Store $store, string $name, array $over = []): Party
    {
        return Party::create(array_merge([
            'store_id' => $store->id,
            'type' => 'customer',
            'name' => $name,
            'is_active' => true,
        ], $over));
    }

    private function invoice(Store $store, Party $customer, string $number): void
    {
        \App\Models\Invoice::create([
            'store_id' => $store->id,
            'module_key' => 'invoice',
            'invoice_number' => $number,
            'invoice_date' => now()->toDateString(),
            'customer_id' => $customer->id,
            'customer_name' => $customer->name,
            'subtotal' => 100,
            'tax_total' => 18,
            'grand_total' => 118,
            'paid_amount' => 118,
            'payment_mode' => 'Cash',
            'status' => 'issued',
        ]);
    }

    public function test_a_customer_the_till_creates_keeps_the_fields_the_till_bills_with(): void
    {
        $created = $this->postJson('/api/customers', [
            'name' => 'Ravi Kumar',
            'phone' => '9876543210',
            'credit_limit' => 5000,
            'default_discount_percent' => 7.5,
        ], $this->asCounter())->assertCreated()->json();

        $rows = $this->getJson('/api/till/masters/parties?type=customer', $this->asCounter())
            ->assertOk()
            ->json('parties');
        $row = collect($rows)->firstWhere('id', $created['id']);

        // The POS prints "% Off" from this number and applies it on quick-add; a
        // list that drops it silently sells at full rate.
        foreach (['id', 'name', 'phone', 'credit_limit', 'current_balance', 'is_active',
                  'default_discount_percent'] as $field) {
            $this->assertArrayHasKey($field, $row, "the party list lost {$field}");
        }
        $this->assertEqualsWithDelta(7.5, (float) $row['default_discount_percent'], 0.001);
    }

    public function test_the_counter_can_ask_for_the_customers_it_bills_most(): void
    {
        $regular = $this->party($this->storeA, 'Zebra Medicals');
        $rare = $this->party($this->storeA, 'Apple Chemists');
        $this->invoice($this->storeA, $regular, 'INV/2026-27/0001');
        $this->invoice($this->storeA, $regular, 'INV/2026-27/0002');
        $this->invoice($this->storeA, $regular, 'INV/2026-27/0003');
        $this->invoice($this->storeA, $rare, 'INV/2026-27/0003');
        $this->party($this->storeB, 'B Customer');

        // The empty customer box opens on habit, and habit lives in the invoices —
        // which the till no longer keeps, so the server has to rank them.
        $this->assertSame(
            ['Apple Chemists', 'Zebra Medicals'],
            array_column($this->getJson('/api/till/masters/parties?type=customer', $this->asCounter())->json('parties'), 'name')
        );

        $frequent = $this->getJson('/api/till/masters/parties?type=customer&sort=frequent', $this->asCounter())
            ->assertOk()
            ->json('parties');
        $this->assertSame(['Zebra Medicals', 'Apple Chemists'], array_column($frequent, 'name'));
        $this->assertSame(3, $frequent[0]['invoice_count']);
    }

    public function test_a_party_of_any_kind_the_till_creates_lands_on_the_server(): void
    {
        $supplier = $this->postJson('/api/till/masters/parties', [
            'type' => 'supplier',
            'name' => 'Amazon Pharma',
            'gstin' => '29AAACH7409R1ZZ',
            'credit_limit' => 50000,
        ], $this->asCounter())->assertCreated()->json();
        $this->assertSame($this->storeA->id, (int) Party::find($supplier['id'])->store_id);
        $this->assertSame('supplier', Party::find($supplier['id'])->type);

        $doctor = $this->postJson('/api/till/masters/parties', [
            'type' => 'doctor',
            'name' => 'Dr. K. Menon',
            'reg_no' => 'KMC-48291',
            'meta' => ['clinic_name' => 'City Health Care'],
        ], $this->asCounter())->assertCreated()->json();

        // The row the till reads back is the row it wrote: a doctor without its
        // registration or clinic prints an incomplete prescription bill.
        $doctors = $this->getJson('/api/till/masters/parties?type=doctor', $this->asCounter())
            ->assertOk()
            ->json('parties');
        $this->assertSame(['Dr. K. Menon'], array_column($doctors, 'name'));
        $this->assertSame('KMC-48291', $doctors[0]['reg_no']);
        $this->assertSame(['clinic_name' => 'City Health Care'], $doctors[0]['meta']);

        $this->putJson('/api/till/masters/parties/' . $doctor['id'], [
            'meta' => ['clinic_name' => 'City Health Care', 'speciality' => 'Dermatology'],
            'default_discount_percent' => 3,
        ], $this->asCounter())->assertOk();
        $this->assertEquals(
            ['clinic_name' => 'City Health Care', 'speciality' => 'Dermatology'],
            Party::find($doctor['id'])->meta
        );
    }

    public function test_a_retail_counter_cannot_make_a_clinical_party(): void
    {
        $this->storeA->update(['store_type' => 'electronics']);

        $this->postJson('/api/till/masters/parties', [
            'type' => 'doctor',
            'name' => 'Dr. Nobody',
        ], $this->asCounter())->assertStatus(422);
        $this->assertNull(Party::where('name', 'Dr. Nobody')->first());
    }

    public function test_another_store_s_party_cannot_be_edited_or_withdrawn_through_this_counter(): void
    {
        $other = $this->party($this->storeB, 'B Customer');

        $this->putJson('/api/till/masters/parties/' . $other->id, ['name' => 'Renamed Away'], $this->asCounter())
            ->assertNotFound();
        $this->deleteJson('/api/till/masters/parties/' . $other->id, [], $this->asCounter())
            ->assertNotFound();

        $this->assertNotSame('Renamed Away', $other->fresh()->name);
        $this->assertTrue((bool) $other->fresh()->is_active);
    }

    public function test_another_store_s_customer_is_not_readable_through_this_counter(): void
    {
        $other = $this->party($this->storeB, 'B Customer', ['phone' => '9000000001']);
        $mine = $this->party($this->storeA, 'A Customer', ['phone' => '9000000002']);

        $this->getJson('/api/customers/' . $other->id, $this->asCounter())->assertNotFound();
        $this->getJson('/api/customers/' . $mine->id, $this->asCounter())
            ->assertOk()
            ->assertJsonPath('name', 'A Customer');

        // Editing by an id the counter does not own must not reach the row.
        $this->putJson('/api/customers/' . $other->id, ['name' => 'Renamed Away'], $this->asCounter())
            ->assertNotFound();
        $this->assertNotSame('Renamed Away', $other->fresh()->name);
    }

    public function test_a_person_with_no_store_context_is_refused_not_guesses(): void
    {
        $user = \App\Models\User::create([
            'name' => 'No Store',
            'email' => 'nostore@example.test',
            'password' => bcrypt('secret'),
            'role' => 'cashier',
        ]);

        $this->actingAs($user, 'sanctum')
            ->getJson('/api/till/masters/products')
            ->assertStatus(422);
    }
}
