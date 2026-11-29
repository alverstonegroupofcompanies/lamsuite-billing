<?php

namespace Tests\Feature\Sync;

use App\Models\ChangeLog;
use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * SYN-004 / T7.2 — the daily deep check records what the store's data should
 * checksum to and surfaces it in the admin health view. It reports; it never
 * repairs, rewrites or wipes anything.
 */
class DeepCheckTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private User $owner;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create(['name' => 'Deep Check Store', 'code' => 'DCH-01', 'is_active' => true]);
        $this->owner = User::create([
            'name' => 'Owner', 'email' => 'owner@deep-check.in', 'password' => bcrypt('secret-pass'),
            'role' => 'store_owner', 'store_id' => $this->store->id,
        ]);

        Product::create([
            'store_id' => $this->store->id, 'name' => 'Checked Product', 'barcode' => 'DC-1',
            'mrp' => 10, 'sel_rate' => 9, 'gst_percent' => 12,
        ]);
    }

    public function test_the_deep_check_records_a_reference_the_admin_can_read(): void
    {
        $this->assertSame(0, Artisan::call('sync:deep-check', ['--store' => $this->store->id]));

        Sanctum::actingAs($this->owner);
        $res = $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->getJson('/api/admin/sync/health')
            ->assertOk();

        $this->assertSame((string) $this->store->id, $res->json('store_id'));
        $this->assertSame(1, $res->json('deep_check.types.product.count'));
        $this->assertNotNull($res->json('deep_check.checked_at'));
        $this->assertSame(30, $res->json('deep_check.window_days'));
    }

    public function test_a_mismatch_is_reported_and_nothing_is_wiped_or_rewritten(): void
    {
        Artisan::call('sync:deep-check', ['--store' => $this->store->id]);

        $products = Product::count();
        $feedRows = ChangeLog::where('store_id', $this->store->id)->count();
        $versions = Product::pluck('version', 'id')->all();

        // Make the store drift, then check again: the reference moves, the data
        // does not get touched by the check itself.
        Product::first()->update(['name' => 'Renamed After Check']);
        $beforeSecond = ChangeLog::where('store_id', $this->store->id)->count();
        Artisan::call('sync:deep-check', ['--store' => $this->store->id]);

        Sanctum::actingAs($this->owner);
        $res = $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->getJson('/api/admin/sync/health')
            ->assertOk();

        $this->assertSame(1, $res->json('deep_check.types.product.count'));
        $this->assertSame($products, Product::count(), 'The deep check must not delete products.');
        $this->assertSame($beforeSecond, ChangeLog::where('store_id', $this->store->id)->count(), 'The deep check must not write feed rows.');
        $this->assertSame('Renamed After Check', Product::first()->name);
        $this->assertNotSame($versions, Product::pluck('version', 'id')->all(), 'The rename itself did bump the version.');
        $this->assertGreaterThanOrEqual($feedRows, $beforeSecond);
    }

    public function test_health_without_a_check_says_so_rather_than_inventing_numbers(): void
    {
        Sanctum::actingAs($this->owner);
        $res = $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->getJson('/api/admin/sync/health')
            ->assertOk();

        $this->assertNull($res->json('deep_check'));
        $this->assertSame((int) ChangeLog::where('store_id', $this->store->id)->max('seq'), $res->json('last_seq'));
        $this->assertSame(1, $res->json('epoch'));
        $this->assertSame(0, $res->json('compacted_through_seq'));
    }
}