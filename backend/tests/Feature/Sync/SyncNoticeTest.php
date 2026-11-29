<?php

namespace Tests\Feature\Sync;

use App\Models\Product;
use App\Models\Store;
use App\Models\StoreSyncState;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-110 / T6.1: the notice channel asks one cheap question. An idle store
 * answers from one row; a moved sequence (or epoch) answers immediately; a
 * long-poll only holds when the caller is already up to date.
 */
class SyncNoticeTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Notice Store',
            'code' => 'NOTE-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    public function test_it_reports_the_store_sequence_and_epoch(): void
    {
        Product::create([
            'store_id' => $this->store->id,
            'name' => 'Notice Pill',
            'barcode' => 'NOTE-1',
            'mrp' => 5,
            'sel_rate' => 5,
            'gst_percent' => 12,
        ]);
        $state = StoreSyncState::find($this->store->id);

        $res = $this->getJson('/api/sync/notice')->assertStatus(200);

        $this->assertSame((int) $state->last_seq, $res->json('seq'));
        $this->assertSame((int) $state->epoch, $res->json('epoch'));
        $this->assertNotEmpty($res->json('server_time'));
    }

    private function primeState(): StoreSyncState
    {
        return StoreSyncState::create([
            'store_id' => $this->store->id,
            'last_seq' => 0,
            'epoch' => 1,
            'compacted_through_seq' => 0,
        ]);
    }

    public function test_an_up_to_date_long_poll_answers_when_the_wait_runs_out(): void
    {
        $state = $this->primeState();
        $started = microtime(true);

        $res = $this->getJson('/api/sync/notice?wait=1&since_seq=' . (int) $state->last_seq . '&epoch=' . (int) $state->epoch)
            ->assertStatus(200);

        $this->assertGreaterThanOrEqual(0.9, microtime(true) - $started);
        $this->assertSame((int) $state->last_seq, $res->json('seq'));
    }

    public function test_a_moved_sequence_answers_without_waiting(): void
    {
        $state = $this->primeState();
        $state->update(['last_seq' => 7]);

        $started = microtime(true);
        $res = $this->getJson('/api/sync/notice?wait=2&since_seq=0&epoch=' . (int) $state->epoch)
            ->assertStatus(200);

        $this->assertLessThan(0.9, microtime(true) - $started);
        $this->assertSame((int) $state->last_seq, $res->json('seq'));
    }

    public function test_a_store_with_no_feed_yet_answers_zero(): void
    {
        StoreSyncState::where('store_id', $this->store->id)->delete();

        $res = $this->getJson('/api/sync/notice')->assertStatus(200);

        $this->assertSame(0, $res->json('seq'));
        $this->assertSame(1, $res->json('epoch'));
    }
}