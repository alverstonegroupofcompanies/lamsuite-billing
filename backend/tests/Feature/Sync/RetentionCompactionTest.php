<?php

namespace Tests\Feature\Sync;

use App\Models\ChangeLog;
use App\Models\CompanySetting;
use App\Models\DeviceSession;
use App\Models\Product;
use App\Models\Store;
use App\Models\StoreSyncState;
use App\Services\Sync\SyncRetentionService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-006 / T7.4: the feed is trimmed to the retention window, but never past
 * a counter whose heartbeat is still inside that window. A counter that has been
 * quiet longer than the window no longer holds the feed back; the next pull
 * tells it to resync instead.
 */
class RetentionCompactionTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create(['name' => 'Retention Store', 'code' => 'RET-01', 'is_active' => true]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    private function feed(int $rows): void
    {
        for ($i = 1; $i <= $rows; $i++) {
            Product::create([
                'store_id' => $this->store->id,
                'name' => 'Product ' . $i,
                'barcode' => 'RET-' . $i,
                'mrp' => 10,
                'sel_rate' => 9,
                'gst_percent' => 12,
            ]);
        }
    }

    private function ageFeed(int $days): void
    {
        ChangeLog::where('store_id', $this->store->id)->update(['created_at' => now()->subDays($days)]);
    }

    private function counter(int $cursor, int $reportedDaysAgo = 0): DeviceSession
    {
        return DeviceSession::create([
            'store_id' => $this->store->id,
            'device_uuid' => 'uuid-ret-' . $cursor,
            'session_id' => 'sess-ret-' . $cursor,
            'counter_code' => 'C' . $cursor,
            'status' => 'online',
            'is_active' => true,
            'last_active_at' => now(),
            'sync_pull_seq' => $cursor,
            'sync_reported_at' => now()->subDays($reportedDaysAgo),
        ]);
    }

    private function compact(): array
    {
        return app(SyncRetentionService::class)->compact($this->store->id);
    }

    public function test_compaction_never_passes_a_counter_still_reporting(): void
    {
        $this->feed(5);
        $this->ageFeed(40);
        $this->counter(3);

        $result = $this->compact();

        $this->assertSame(3, $result['floor']);
        $this->assertSame(3, $result['deleted']);
        $this->assertTrue($result['held_back'], 'The counter inside the window is the reason the floor stopped at 3.');
        $this->assertSame(2, ChangeLog::where('store_id', $this->store->id)->count());

        $this->actAsClaimedCounterOfRequestedStore();
        $res = $this->getJson('/api/sync/pull?types[]=product&epoch=1&cursors[product]=3')->assertStatus(200);
        $this->assertSame([], $res->json('resync_required'));
        $this->assertSame(['4', '5'], array_column($res->json('changes.product.rows'), 'id'));
    }

    public function test_a_counter_quiet_past_retention_does_not_hold_the_feed(): void
    {
        $this->feed(5);
        $this->ageFeed(40);
        $this->counter(1, 60);

        $result = $this->compact();

        $this->assertSame(5, $result['floor']);
        $this->assertSame(5, $result['deleted']);
        $this->assertFalse($result['held_back']);
        $this->assertSame(1, $result['resync_marked'], 'The stale counter is named, not waited for.');

        $this->actAsClaimedCounterOfRequestedStore();
        $res = $this->getJson('/api/sync/pull?types[]=product&epoch=1&cursors[product]=1')->assertStatus(200);
        $this->assertSame([['type' => 'product', 'reason' => 'cursor_below_compaction']], $res->json('resync_required'));
    }

    public function test_the_owner_retention_setting_shortens_the_window(): void
    {
        CompanySetting::create([
            'store_id' => $this->store->id,
            'key' => 'sync',
            'value' => ['retention_days' => 7],
        ]);
        $this->feed(4);
        $this->ageFeed(10);

        $result = $this->compact();

        $this->assertSame(4, $result['floor']);
        $this->assertSame(4, $result['deleted']);
    }

    public function test_the_default_window_keeps_ten_day_old_rows(): void
    {
        $this->feed(4);
        $this->ageFeed(10);

        $result = $this->compact();

        $this->assertSame(0, $result['floor']);
        $this->assertSame(0, $result['deleted']);
        $this->assertSame(4, ChangeLog::where('store_id', $this->store->id)->count());
    }

    public function test_the_floor_never_moves_backwards(): void
    {
        $this->feed(5);
        $this->ageFeed(40);
        StoreSyncState::where('store_id', $this->store->id)->update(['compacted_through_seq' => 4]);
        ChangeLog::where('store_id', $this->store->id)->where('seq', '>', 3)->delete();

        $result = $this->compact();

        $this->assertSame(4, $result['floor']);
        $this->assertSame(3, $result['deleted'], 'Only the rows at or below the old floor go, and the boundary itself is never lowered.');
        $state = StoreSyncState::find($this->store->id);
        $this->assertSame(4, $state->compacted_through_seq);
    }

    public function test_the_compact_command_runs_across_stores(): void
    {
        $this->feed(2);
        $this->ageFeed(40);
        $other = Store::create(['name' => 'Quiet Store', 'code' => 'RET-02', 'is_active' => true]);

        $this->artisan('sync:compact')->assertSuccessful();

        $this->assertSame(2, StoreSyncState::find($this->store->id)->compacted_through_seq);
        $this->assertNull(StoreSyncState::find($other->id), 'A store with no feed is left untouched.');
    }
}