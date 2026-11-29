<?php

namespace Tests\Feature\Sync;

use App\Models\Party;
use App\Models\Product;
use App\Models\Store;
use App\Models\StoreSyncState;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * SYNC-102 / T2.5: a poll with nothing new costs one query per type and a
 * couple of kilobytes, so a idle till can ask every few seconds.
 */
class ZeroChangePullTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Idle Store',
            'code' => 'IDLE-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    private function prime(): void
    {
        Product::create(['store_id' => $this->store->id, 'name' => 'P', 'barcode' => 'I-1', 'mrp' => 1, 'sel_rate' => 1, 'gst_percent' => 12]);
        Party::create(['store_id' => $this->store->id, 'type' => 'customer', 'name' => 'C', 'is_active' => true]);
    }

    public function test_an_up_to_date_pull_is_small_and_empty(): void
    {
        $this->prime();
        $last = StoreSyncState::where('store_id', $this->store->id)->value('last_seq');

        $res = $this->getJson("/api/sync/pull?types[]=product&types[]=party&epoch=1&cursors[product]={$last}&cursors[party]={$last}")
            ->assertStatus(200);

        $this->assertSame([], $res->json('changes.product.rows'));
        $this->assertSame([], $res->json('changes.party.rows'));
        $this->assertSame($last, $res->json('changes.product.next_cursor'));
        $this->assertLessThanOrEqual(2048, strlen($res->getContent()));
    }

    public function test_an_up_to_date_pull_runs_one_change_query_per_type(): void
    {
        $this->prime();
        $last = StoreSyncState::where('store_id', $this->store->id)->value('last_seq');

        $queries = [];
        DB::listen(function ($query) use (&$queries) {
            if (str_contains($query->sql, 'from "change_log"')) {
                $queries[] = $query->sql;
            }
        });

        $this->getJson("/api/sync/pull?types[]=product&types[]=party&types[]=salesperson&epoch=1&cursors[product]={$last}&cursors[party]={$last}&cursors[salesperson]={$last}")
            ->assertStatus(200);

        $this->assertCount(3, $queries, 'One change_log read per requested type, no per-row queries.');
    }
}