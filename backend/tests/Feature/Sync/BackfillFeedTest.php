<?php

namespace Tests\Feature\Sync;

use App\Models\ChangeLog;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T1.8: a store that existed before the feed gets one snapshot row per entity,
 * resumably and idempotently, without pretending anything was edited.
 */
class BackfillFeedTest extends TestCase
{
    use RefreshDatabase;

    public function test_backfill_writes_one_snapshot_per_row_and_is_idempotent(): void
    {
        $store = Store::create(['name' => 'Backfill Store', 'code' => 'BF-01', 'state_code' => '32', 'is_active' => true, 'version' => 1]);

        $this->insertProductBypassingEvents($store->id, 'Legacy One', 'LEG-1');
        $this->insertProductBypassingEvents($store->id, 'Legacy Two', 'LEG-2');

        $this->assertSame(0, ChangeLog::count());

        $this->artisan('sync:backfill-feed', ['--store' => $store->id])->assertExitCode(0);

        $rows = ChangeLog::where('store_id', $store->id)->where('entity_type', 'product')->orderBy('seq')->get();
        $this->assertCount(2, $rows);
        $this->assertSame(['snapshot', 'snapshot'], $rows->pluck('op')->all());
        $this->assertEqualsCanonicalizing(['Legacy One', 'Legacy Two'], $rows->pluck('payload')->pluck('name')->all());

        $this->artisan('sync:backfill-feed', ['--store' => $store->id])->assertExitCode(0);
        $this->assertSame(2, ChangeLog::where('store_id', $store->id)->where('entity_type', 'product')->count());
    }

    public function test_dry_run_reports_without_writing(): void
    {
        $store = Store::create(['name' => 'Dry Store', 'code' => 'DRY-01', 'state_code' => '32', 'is_active' => true, 'version' => 1]);
        $this->insertProductBypassingEvents($store->id, 'Dry Run', 'DRY-1');

        $this->artisan('sync:backfill-feed', ['--store' => $store->id, '--dry-run' => true])->assertExitCode(0);

        $this->assertSame(0, ChangeLog::count());
    }

    public function test_backfill_gives_legacy_rows_a_version(): void
    {
        $store = Store::create(['name' => 'Version Store', 'code' => 'VER-01', 'state_code' => '32', 'is_active' => true, 'version' => 1]);
        $this->insertProductBypassingEvents($store->id, 'No Version', 'VER-1', 0);

        $this->artisan('sync:backfill-feed', ['--store' => $store->id])->assertExitCode(0);

        $this->assertSame(1, (int) DB::table('products')->where('barcode', 'VER-1')->value('version'));
        $this->assertSame(1, (int) ChangeLog::where('store_id', $store->id)->sole()->version);
    }

    private function insertProductBypassingEvents(int $storeId, string $name, string $barcode, int $version = 1): void
    {
        DB::table('products')->insert([
            'store_id' => $storeId,
            'name' => $name,
            'barcode' => $barcode,
            'hsn_sac_code' => '3004',
            'mrp' => 10,
            'sel_rate' => 9,
            'gst_percent' => 12,
            'version' => $version,
            'is_active' => true,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }
}