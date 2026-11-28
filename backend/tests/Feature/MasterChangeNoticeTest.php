<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use App\Models\MasterLookup;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Models\SyncEvent;
use App\Models\User;
use App\Services\Store\RemoteResetNotice;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * A till only learns its masters moved when the server says so. Panel edits wrote
 * the rows and stayed silent, so a counter already open billed against the rates it
 * booted with until it restarted.
 *
 * RST-01 is the other half: a reset notice is an audit row every pull re-reads, so
 * once the owner re-imports masters over a reset, the stale wipe has to stop deleting
 * the catalog that supersedes it.
 */
class MasterChangeNoticeTest extends TestCase
{
    use RefreshDatabase;

    protected Store $store;
    protected User $admin;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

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

    public function test_panel_product_edit_notifies_open_counters(): void
    {
        $res = $this->actingAs($this->admin, 'sanctum')
            ->postJson('/api/admin/products', [
                'store_id' => $this->store->id,
                'name' => 'Paracetamol 650mg',
                'barcode' => '8901234567890',
                'hsn_sac_code' => '30049099',
                'mrp' => 35.00,
                'sel_rate' => 30.00,
                'gst_percent' => 12.00,
            ]);

        $res->assertStatus(201);

        $event = SyncEvent::where('entity_type', 'product')->sole();
        $this->assertSame($this->store->id, (int) $event->store_id);
        $this->assertSame((string) $res->json('id'), $event->entity_id);
        $this->assertSame('created', $event->action);
        $this->assertSame('resolved', $event->status);
    }

    public function test_panel_party_edit_notifies_open_counters(): void
    {
        $res = $this->actingAs($this->admin, 'sanctum')
            ->postJson('/api/admin/parties', [
                'store_id' => $this->store->id,
                'type' => 'customer',
                'name' => 'Rahul Sharma',
                'phone' => '9876543210',
            ]);

        $res->assertStatus(201);

        $event = SyncEvent::where('entity_type', 'party')->sole();
        $this->assertSame((string) $res->json('id'), $event->entity_id);
        $this->assertSame('created', $event->action);
    }

    public function test_bulk_edit_and_import_each_notify_once_rather_than_per_row(): void
    {
        $products = collect([
            ['Delta Colon', 'DC-1'],
            ['Dolo 650', 'DC-2'],
        ])->map(fn ($row) => Product::create([
            'store_id' => $this->store->id,
            'name' => $row[0],
            'barcode' => $row[1],
            'hsn_sac_code' => '30049099',
            'mrp' => 40,
            'sel_rate' => 36,
            'gst_percent' => 12,
        ]));

        $this->actingAs($this->admin, 'sanctum')
            ->postJson('/api/admin/products/bulk-edit', [
                'store_id' => $this->store->id,
                'product_ids' => $products->pluck('id')->all(),
                'action' => 'set_gst',
                'value' => 5,
            ])
            ->assertStatus(200);

        $this->assertSame(1, SyncEvent::where('entity_type', 'product')->where('action', 'bulk_update')->count());
        $this->assertSame(
            0,
            SyncEvent::where('entity_type', 'product')->whereIn('entity_id', $products->pluck('id')->all())->count(),
            'A bulk job is one notice, not one per row.'
        );

        $this->actingAs($this->admin, 'sanctum')
            ->postJson('/api/admin/masters/import', [
                'store_id' => $this->store->id,
                'type' => 'products',
                'rows' => [
                    ['name' => 'Crocin 500', 'barcode' => 'CR-1', 'mrp' => 25, 'sel_rate' => 22, 'gst_percent' => 12],
                ],
            ])
            ->assertStatus(200);

        $this->assertSame(2, SyncEvent::where('entity_type', 'product')->where('action', 'bulk_update')->count());
    }

    public function test_a_failed_write_notifies_nobody(): void
    {
        // The barcode clash returns 422 before any row is written, and a till that
        // pulled on a phantom notice would simply fetch nothing back.
        Product::create([
            'store_id' => $this->store->id, 'name' => 'Taken', 'barcode' => 'DUP-1',
            'hsn_sac_code' => '30049099', 'mrp' => 10, 'sel_rate' => 9, 'gst_percent' => 12,
        ]);

        $this->actingAs($this->admin, 'sanctum')
            ->postJson('/api/admin/products', [
                'store_id' => $this->store->id,
                'name' => 'Duplicate Barcode Item',
                'barcode' => 'DUP-1',
                'hsn_sac_code' => '30049099',
                'mrp' => 10,
                'sel_rate' => 9,
                'gst_percent' => 12,
            ])
            ->assertStatus(422);

        $this->assertSame(0, SyncEvent::whereIn('entity_type', ['product', 'party'])->count());
    }

    public function test_a_master_lookup_edit_stays_out_of_the_notice(): void
    {
        // The till's pull ingests products, batches and parties. Lookups arrive on
        // another path, so announcing one would wake every counter for nothing.
        $this->actingAs($this->admin, 'sanctum')
            ->postJson('/api/admin/lookups', [
                'store_id' => $this->store->id,
                'type' => 'group',
                'name' => 'Analgesic',
            ])
            ->assertStatus(201);

        $this->assertSame(0, SyncEvent::whereIn('entity_type', ['product', 'party'])->count());
    }

    public function test_reset_notice_wipes_the_catalog_while_the_store_has_not_replaced_it(): void
    {
        $this->seedResetNotice('2026-11-26 15:18:56', ['reset_invoices' => true, 'reset_products' => true, 'reset_customers' => true]);
        $this->makeProduct('2026-11-26 14:00:00');

        $notice = app(RemoteResetNotice::class)->forStore($this->store->id);

        $this->assertFalse($notice['catalog_superseded']);
        $this->assertTrue($notice['options']['reset_products']);
        $this->assertTrue($notice['options']['reset_customers']);
        // The transactional scopes belong to the reset and are nobody else's to clear.
        $this->assertTrue($notice['options']['reset_invoices']);
    }

    public function test_reset_notice_stops_wiping_a_catalog_that_was_reimported_over_it(): void
    {
        $this->seedResetNotice('2026-11-26 15:18:56', ['reset_invoices' => true, 'reset_products' => true, 'reset_customers' => true]);
        // The migration/panel import that answered the reset, written 20 minutes later.
        $this->makeProduct('2026-11-26 15:38:00');

        $notice = app(RemoteResetNotice::class)->forStore($this->store->id);

        $this->assertTrue($notice['catalog_superseded']);
        $this->assertStringStartsWith('2026-11-26T15:18:56', $notice['reset_at']);
        $this->assertFalse($notice['options']['reset_products']);
        $this->assertFalse($notice['options']['reset_customers']);
        $this->assertTrue($notice['options']['reset_invoices']);
    }

    public function test_pull_downgrades_its_own_reset_events_once_the_catalog_moved(): void
    {
        $this->seedResetNotice('2026-11-26 15:18:56', ['reset_invoices' => true, 'reset_products' => true, 'reset_customers' => true]);
        SyncEvent::create([
            'store_id' => $this->store->id,
            'entity_type' => 'store_reset',
            'entity_id' => (string) $this->store->id,
            'action' => 'reset',
            'status' => 'resolved',
            'client_data' => ['options' => ['reset_invoices' => true, 'reset_products' => true]],
        ]);
        $this->makeProduct('2026-11-26 15:38:00');

        $res = $this->getJson("/api/sync/pull/deltas?since_watermark=0&store_id={$this->store->id}")->assertStatus(200);

        $res->assertJsonPath('last_reset_options.reset_products', false);
        $res->assertJsonPath('last_reset_options.reset_invoices', true);
        $res->assertJsonPath('sync_events.0.client_data.options.reset_products', false);
        $res->assertJsonPath('sync_events.0.client_data.options.reset_invoices', true);
        $this->assertCount(1, $res->json('products'));

        // The stored event is left as it was written; the downgrade is for this reader.
        $this->assertTrue(
            SyncEvent::where('entity_type', 'store_reset')->sole()->client_data['options']['reset_products']
        );
    }

    public function test_notice_is_quiet_for_a_store_that_was_never_reset(): void
    {
        $this->makeProduct('2026-11-26 15:38:00');

        $notice = app(RemoteResetNotice::class)->forStore($this->store->id);

        $this->assertNull($notice['reset_at']);
        $this->assertNull($notice['options']);
        $this->assertFalse($notice['catalog_superseded']);
    }

    private function seedResetNotice(string $at, array $options): void
    {
        AuditLog::create([
            'store_id' => $this->store->id,
            'action' => 'remote_store_reset',
            'entity_type' => 'Store',
            'entity_id' => (string) $this->store->id,
            'new_values' => ['options' => $options],
            'created_at' => $at,
        ]);
    }

    private function makeProduct(string $updatedAt): Product
    {
        $product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Amoxicillin 500mg',
            'barcode' => 'AMX-' . str_replace([' ', ':'], '', $updatedAt),
            'hsn_sac_code' => '3004',
            'mrp' => 50,
            'sel_rate' => 45,
            'gst_percent' => 12,
        ]);

        $batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $product->id,
            'batch_no' => 'AMX-01',
            'expiry_date' => '2028-05-01',
            'stock_qty' => 10,
            'mrp' => 50,
            'selling_rate' => 45,
        ]);

        MasterLookup::create(['store_id' => $this->store->id, 'type' => 'unit', 'name' => 'Strip']);
        $party = Party::create(['store_id' => $this->store->id, 'type' => 'customer', 'name' => 'Jane Doe']);

        // Eloquent would stamp updated_at with now(), so the rows' age is set directly,
        // and every master the notice can wipe has to carry the same age.
        foreach (['products' => $product->id, 'product_batches' => $batch->id, 'parties' => $party->id] as $table => $id) {
            \Illuminate\Support\Facades\DB::table($table)->where('id', $id)->update(['updated_at' => $updatedAt]);
        }

        return $product;
    }
}
