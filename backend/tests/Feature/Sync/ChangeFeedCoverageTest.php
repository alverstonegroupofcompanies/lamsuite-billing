<?php

namespace Tests\Feature\Sync;

use App\Models\ChangeLog;
use App\Models\PriceList;
use App\Models\PriceListItem;
use App\Models\Product;
use App\Models\Store;
use App\Models\SyncEvent;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-101 / R2: one change row per master write, produced by the model itself,
 * so a till learns about panel edits, archive and delete without a restart.
 */
class ChangeFeedCoverageTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private User $admin;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Metro Superstore',
            'code' => 'METRO-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
            'store_type' => 'pharmacy',
        ]);

        $this->admin = User::create([
            'name' => 'Store Owner',
            'email' => 'owner@metro.in',
            'password' => bcrypt('password123'),
            'role' => 'store_owner',
            'store_id' => $this->store->id,
        ]);
    }

    public function test_a_product_create_update_and_delete_each_append_exactly_one_change(): void
    {
        $created = $this->actingAs($this->admin, 'sanctum')->postJson('/api/admin/products', [
            'store_id' => $this->store->id,
            'name' => 'Paracetamol 650mg',
            'barcode' => '8901234567890',
            'hsn_sac_code' => '30049099',
            'mrp' => 35.00,
            'sel_rate' => 30.00,
            'gst_percent' => 12.00,
        ])->assertStatus(201);

        $id = (string) $created->json('id');

        $log = ChangeLog::where('entity_type', 'product')->where('entity_id', $id)->sole();
        $this->assertSame($this->store->id, (int) $log->store_id);
        $this->assertSame('created', $log->op);
        $this->assertSame(1, (int) $log->version);
        $this->assertSame('Paracetamol 650mg', $log->payload['name']);

        $this->actingAs($this->admin, 'sanctum')
            ->putJson("/api/admin/products/{$id}", ['name' => 'Paracetamol 500mg'])
            ->assertStatus(200);

        $rows = ChangeLog::where('entity_type', 'product')->where('entity_id', $id)->orderBy('seq')->get();
        $this->assertCount(2, $rows, 'An edit must append exactly one change.');
        $this->assertSame('updated', $rows[1]->op);
        $this->assertSame(2, (int) $rows[1]->version);
        $this->assertContains('name', $rows[1]->changed_fields);

        $this->actingAs($this->admin, 'sanctum')
            ->deleteJson("/api/admin/products/{$id}")
            ->assertStatus(200);

        $tombstone = ChangeLog::where('entity_type', 'product')->where('entity_id', $id)->where('op', 'deleted')->sole();
        $this->assertNull($tombstone->payload, 'A tombstone must not carry the deleted row.');
        $this->assertSame(3, (int) $tombstone->version);
    }

    public function test_a_party_create_update_and_delete_append_changes(): void
    {
        $created = $this->actingAs($this->admin, 'sanctum')->postJson('/api/admin/parties', [
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'Rahul Sharma',
            'phone' => '9876543210',
        ])->assertStatus(201);

        $id = (string) $created->json('id');
        $this->assertSame('created', ChangeLog::where('entity_type', 'party')->where('entity_id', $id)->sole()->op);

        $this->actingAs($this->admin, 'sanctum')
            ->putJson("/api/admin/parties/{$id}", ['phone' => '9876500000'])
            ->assertStatus(200);

        $this->assertSame(2, ChangeLog::where('entity_type', 'party')->where('entity_id', $id)->count());

        $this->actingAs($this->admin, 'sanctum')->deleteJson("/api/admin/parties/{$id}")->assertStatus(200);
        $this->assertNull(
            ChangeLog::where('entity_type', 'party')->where('entity_id', $id)->where('op', 'deleted')->sole()->payload
        );
    }

    public function test_a_lookup_edit_reaches_the_feed_even_though_it_wakes_no_till_notice(): void
    {
        $res = $this->actingAs($this->admin, 'sanctum')->postJson('/api/admin/lookups', [
            'store_id' => $this->store->id,
            'type' => 'group',
            'name' => 'Analgesic',
        ])->assertStatus(201);

        $this->assertSame(
            1,
            ChangeLog::where('entity_type', 'lookup')->where('entity_id', (string) $res->json('id'))->count()
        );
        $this->assertSame(0, SyncEvent::whereIn('entity_type', ['product', 'party'])->count());
    }

    public function test_a_price_list_item_change_carries_its_parent_store(): void
    {
        $product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Dolo 650',
            'barcode' => 'DOLO-1',
            'hsn_sac_code' => '30049099',
            'mrp' => 30,
            'sel_rate' => 27,
            'gst_percent' => 12,
        ]);

        $list = PriceList::create([
            'store_id' => $this->store->id,
            'name' => 'Retail',
            'is_active' => true,
            'priority' => 0,
        ]);

        $item = PriceListItem::create([
            'price_list_id' => $list->id,
            'product_id' => $product->id,
            'rate' => 25,
            'discount_percent' => 0,
            'min_qty' => 1,
        ]);

        $log = ChangeLog::where('entity_type', 'price_list_item')->where('entity_id', (string) $item->id)->sole();
        $this->assertSame($this->store->id, (int) $log->store_id);
        $this->assertSame('created', $log->op);

        $item->update(['rate' => 24]);

        $latest = ChangeLog::where('entity_type', 'price_list_item')->where('entity_id', (string) $item->id)->orderByDesc('seq')->first();
        $this->assertSame(2, (int) $latest->version);
        $this->assertContains('rate', $latest->changed_fields);
    }

    public function test_a_salesperson_change_never_carries_the_pin(): void
    {
        $res = $this->actingAs($this->admin, 'sanctum')->postJson('/api/admin/salespeople', [
            'name' => 'Asha Menon',
            'pin' => '739184',
        ])->assertStatus(201);

        $log = ChangeLog::where('entity_type', 'salesperson')->where('entity_id', (string) $res->json('salesperson.id'))->sole();

        $this->assertArrayNotHasKey('pin', $log->payload);
        $this->assertArrayNotHasKey('pin_hash', $log->payload);
    }

    public function test_a_save_with_nothing_changed_appends_nothing(): void
    {
        $product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Crocin 500',
            'barcode' => 'CR-1',
            'hsn_sac_code' => '30049099',
            'mrp' => 25,
            'sel_rate' => 22,
            'gst_percent' => 12,
        ]);

        $before = ChangeLog::count();
        $product->save();

        $this->assertSame($before, ChangeLog::count(), 'A no-op save must not append a change.');
    }

    public function test_an_update_bumps_the_version_once_even_when_the_controller_also_sets_it(): void
    {
        $product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Amoxicillin 500mg',
            'barcode' => 'AMX-1',
            'hsn_sac_code' => '3004',
            'mrp' => 50,
            'sel_rate' => 45,
            'gst_percent' => 12,
        ]);

        $this->actingAs($this->admin, 'sanctum')
            ->putJson("/api/admin/products/{$product->id}", ['mrp' => 55])
            ->assertStatus(200)
            ->assertJsonPath('version', 2);

        $this->assertSame(2, (int) $product->fresh()->version);
        $this->assertSame(1, ChangeLog::where('entity_type', 'product')->where('entity_id', (string) $product->id)->where('op', 'updated')->count());
    }

    public function test_deleting_a_product_tombstones_each_of_its_batches(): void
    {
        $product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Azithromycin 250',
            'barcode' => 'AZI-1',
            'hsn_sac_code' => '3004',
            'mrp' => 90,
            'sel_rate' => 80,
            'gst_percent' => 12,
        ]);

        $batches = collect(['B-101', 'B-102'])->map(fn ($no) => \App\Models\ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $product->id,
            'batch_no' => $no,
            'expiry_date' => '2027-12-31',
            'stock_qty' => 10,
            'mrp' => 90,
            'purchase_rate' => 70,
            'selling_rate' => 80,
        ]));

        $this->actingAs($this->admin, 'sanctum')
            ->deleteJson("/api/admin/products/{$product->id}")
            ->assertStatus(200);

        foreach ($batches as $batch) {
            $tombstone = ChangeLog::where('entity_type', 'product_batch')
                ->where('entity_id', (string) $batch->id)
                ->where('op', 'deleted')
                ->first();

            $this->assertNotNull($tombstone, "Batch {$batch->batch_no} must leave a tombstone.");
            $this->assertNull($tombstone->payload);
            $this->assertSame(2, (int) $tombstone->version);
        }

        $this->assertSame(1, ChangeLog::where('entity_type', 'product')->where('entity_id', (string) $product->id)->where('op', 'deleted')->count());
    }

    public function test_price_list_assignment_logs_each_customer_once(): void
    {
        $customers = collect(['Alpha Traders', 'Beta Chemist', 'Gamma Clinic'])->map(fn ($name) => \App\Models\Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => $name,
            'is_active' => true,
        ]));

        $list = PriceList::create([
            'store_id' => $this->store->id,
            'name' => 'Wholesale',
            'is_active' => true,
        ]);

        $this->actingAs($this->admin, 'sanctum')
            ->postJson("/api/admin/price-lists/{$list->id}/assign", [
                'customer_ids' => $customers->pluck('id')->all(),
            ])
            ->assertStatus(200)
            ->assertJsonPath('assigned_customers', 3);

        foreach ($customers as $customer) {
            $log = ChangeLog::where('entity_type', 'party')
                ->where('entity_id', (string) $customer->id)
                ->where('op', 'updated')
                ->get()
                ->last();

            $this->assertNotNull($log, "{$customer->name} must log its new price list.");
            $this->assertContains('price_list_id', $log->changed_fields);
            $this->assertSame($list->id, $log->payload['price_list_id']);
            $this->assertSame(2, (int) $customer->fresh()->version);
        }
    }

    public function test_saving_price_list_items_tombstones_the_ones_removed(): void
    {
        $keep = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Kept Product',
            'barcode' => 'KP-1',
            'mrp' => 10,
            'sel_rate' => 9,
            'gst_percent' => 12,
        ]);
        $drop = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Dropped Product',
            'barcode' => 'DP-1',
            'mrp' => 20,
            'sel_rate' => 18,
            'gst_percent' => 12,
        ]);

        $list = PriceList::create([
            'store_id' => $this->store->id,
            'name' => 'Seasonal',
            'is_active' => true,
        ]);

        $this->actingAs($this->admin, 'sanctum')
            ->putJson("/api/admin/price-lists/{$list->id}/items", [
                'items' => [
                    ['product_id' => $keep->id, 'rate' => 9],
                    ['product_id' => $drop->id, 'rate' => 18],
                ],
            ])
            ->assertStatus(200);

        $droppedItem = PriceListItem::where('price_list_id', $list->id)->where('product_id', $drop->id)->firstOrFail();

        $this->actingAs($this->admin, 'sanctum')
            ->putJson("/api/admin/price-lists/{$list->id}/items", [
                'items' => [['product_id' => $keep->id, 'rate' => 9]],
            ])
            ->assertStatus(200);

        $tombstone = ChangeLog::where('entity_type', 'price_list_item')
            ->where('entity_id', (string) $droppedItem->id)
            ->where('op', 'deleted')
            ->first();

        $this->assertNotNull($tombstone);
        $this->assertNull($tombstone->payload);
        $this->assertSame($this->store->id, $tombstone->store_id, 'The tombstone carries the list owner store.');
    }

    public function test_deleting_a_price_list_logs_the_customers_it_unassigns(): void
    {
        $customer = \App\Models\Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'Delta Pharma',
            'is_active' => true,
        ]);

        $list = PriceList::create([
            'store_id' => $this->store->id,
            'name' => 'Contract',
            'is_active' => true,
        ]);
        $customer->update(['price_list_id' => $list->id]);

        $this->actingAs($this->admin, 'sanctum')
            ->deleteJson("/api/admin/price-lists/{$list->id}")
            ->assertStatus(200);

        $log = ChangeLog::where('entity_type', 'party')
            ->where('entity_id', (string) $customer->id)
            ->where('op', 'updated')
            ->get()
            ->last();

        $this->assertNotNull($log, 'Unassigning a customer must reach the feed.');
        $this->assertContains('price_list_id', $log->changed_fields);
        $this->assertNull($log->payload['price_list_id']);
        $this->assertSame(1, ChangeLog::where('entity_type', 'price_list')->where('entity_id', (string) $list->id)->where('op', 'deleted')->count());
    }
}