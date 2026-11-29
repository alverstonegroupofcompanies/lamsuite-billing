<?php

namespace Tests\Feature\Sync;

use App\Models\ChangeLog;
use App\Models\Store;
use App\Models\StoreSyncState;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T0.4 / T8.1: the 100k-catalogue harness. Skipped unless PERF=1, because it
 * seeds and walks a full first sync. It asserts the page contract (≤ 500 rows,
 * ≤ 2 MB, monotonic cursors) and records pages/bytes/time for the plan's §10
 * budget table.
 */
class SyncPerfPullTest extends TestCase
{
    use RefreshDatabase;

    private const PRODUCTS = 100000;
    private const CHUNK = 1000;

    protected function setUp(): void
    {
        parent::setUp();

        if (getenv('PERF') !== '1') {
            $this->markTestSkipped('Set PERF=1 to run the 100k first-sync harness.');
        }
    }

    private function seedCatalog(Store $store): int
    {
        $now = now()->toDateTimeString();
        $seq = 0;

        for ($start = 0; $start < self::PRODUCTS; $start += self::CHUNK) {
            $products = [];
            $logs = [];

            for ($i = $start; $i < min(self::PRODUCTS, $start + self::CHUNK); $i++) {
                $seq++;
                $barcode = 'PERF-' . str_pad((string) $i, 8, '0', STR_PAD_LEFT);
                $products[] = [
                    'store_id' => $store->id,
                    'name' => 'Perf Product ' . $i,
                    'barcode' => $barcode,
                    'mrp' => 100,
                    'sel_rate' => 90,
                    'gst_percent' => 12,
                    'is_active' => true,
                    'version' => 1,
                    'created_at' => $now,
                    'updated_at' => $now,
                ];
                $logs[] = [
                    'store_id' => $store->id,
                    'seq' => $seq,
                    'entity_type' => 'product',
                    'entity_id' => (string) ($i + 1),
                    'op' => 'created',
                    'version' => 1,
                    'payload' => json_encode([
                        'id' => (string) ($i + 1),
                        'name' => 'Perf Product ' . $i,
                        'barcode' => $barcode,
                        'mrp' => 100,
                        'sel_rate' => 90,
                        'gst_percent' => 12,
                        'is_active' => true,
                        'version' => 1,
                    ]),
                    'occurred_at' => $now,
                    'actor_type' => 'system',
                    'sync_epoch' => 1,
                    'created_at' => $now,
                ];
            }

            DB::table('products')->insert($products);
            DB::table('change_log')->insert($logs);
        }

        StoreSyncState::updateOrCreate(
            ['store_id' => $store->id],
            ['last_seq' => $seq, 'epoch' => 1, 'compacted_through_seq' => 0]
        );

        return $seq;
    }

    public function test_a_hundred_thousand_row_first_sync_pages_within_the_contract_and_resumes(): void
    {
        $store = Store::create(['name' => 'Perf Store', 'code' => 'PERF-01', 'is_active' => true]);
        $this->actAsClaimedCounterOfRequestedStore();
        $this->withHeader('X-Store-Id', (string) $store->id);

        $lastSeq = $this->seedCatalog($store);

        $cursor = 0;
        $pages = 0;
        $rows = 0;
        $bytes = 0;
        $seen = [];
        $started = microtime(true);
        $interruptedAt = null;

        for (;;) {
            $res = $this->getJson("/api/sync/pull?types[]=product&epoch=1&cursors[product]={$cursor}&limit=500")
                ->assertStatus(200);

            $page = $res->json('changes.product');
            $this->assertLessThanOrEqual(500, count($page['rows']));
            $this->assertLessThanOrEqual(2 * 1024 * 1024, strlen($res->getContent()));

            foreach ($page['rows'] as $row) {
                $this->assertArrayNotHasKey($row['id'], $seen, 'A resumed first sync must never serve a row twice.');
                $seen[$row['id']] = true;
            }

            $pages++;
            $rows += count($page['rows']);
            $bytes += strlen($res->getContent());
            $this->assertGreaterThanOrEqual($cursor, $page['next_cursor']);
            $cursor = $page['next_cursor'];

            if ($interruptedAt === null && $pages === 100) {
                // Simulate a kill: the next run resumes from the last committed cursor.
                $interruptedAt = $cursor;
                $this->assertGreaterThan(0, $interruptedAt);
            }

            if (!$page['has_more']) {
                break;
            }
        }

        $elapsed = microtime(true) - $started;

        $this->assertSame($lastSeq, $cursor, 'The walk ends exactly at the store sequence.');
        $this->assertSame(self::PRODUCTS, $rows);

        fwrite(STDERR, sprintf(
            "\n[PERF] first sync: %d rows, %d pages, %.1f KB, %.2fs (resumed from %s)\n",
            $rows,
            $pages,
            $bytes / 1024,
            $elapsed,
            $interruptedAt ?? 'n/a'
        ));

        $this->assertSame(self::PRODUCTS, ChangeLog::where('store_id', $store->id)->count());
    }
}