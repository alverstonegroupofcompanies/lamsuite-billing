<?php

namespace Tests\Feature;

use App\Models\Counter;
use App\Models\DeviceSession;
use App\Models\Store;
use App\Models\StoreSyncState;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-112 / T6.6 — the owner sees each counter's sync health: how far behind
 * the feed it is, when it last pulled and pushed, what it still owes, and
 * whether it has decisions waiting. The readings ride the counter's heartbeat.
 */
class AdminCounterSyncHealthTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Counter $front;
    private User $owner;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create(['name' => 'Sync Health Store', 'code' => 'SYH-01', 'state_code' => '32', 'is_active' => true]);
        $this->owner = User::create([
            'name' => 'Owner', 'email' => 'owner@sync-health.in', 'password' => bcrypt('password123'),
            'role' => 'store_owner', 'store_id' => $this->store->id,
        ]);
        $this->front = Counter::create([
            'store_id' => $this->store->id, 'counter_code' => 'C01',
            'counter_name' => 'Front Counter', 'status' => 'active', 'device_uuid' => 'uuid-sync-front',
        ]);

        StoreSyncState::create([
            'store_id' => $this->store->id,
            'last_seq' => 42,
            'epoch' => 1,
            'compacted_through_seq' => 0,
        ]);
    }

    private function listCounters()
    {
        return $this->actingAs($this->owner, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->getJson('/api/admin/counters')
            ->assertOk();
    }

    private function row($response): array
    {
        return collect($response->json('counters'))->keyBy('counter_code')['C01'];
    }

    public function test_the_admin_list_reports_lag_ages_and_backlog_per_counter(): void
    {
        DeviceSession::create([
            'store_id' => $this->store->id,
            'counter_id' => $this->front->id,
            'device_uuid' => 'uuid-sync-front',
            'session_id' => 'sess-sync-front',
            'counter_code' => 'C01',
            'status' => 'online',
            'is_active' => true,
            'last_active_at' => now(),
            'sync_pull_seq' => 40,
            'sync_pull_age_seconds' => 30,
            'sync_push_age_seconds' => 120,
            'sync_pending' => 2,
            'sync_failures' => 1,
            'sync_conflicts' => 1,
            'sync_reported_at' => now(),
        ]);

        $row = $this->row($this->listCounters());

        $this->assertSame(40, $row['sync_pull_seq']);
        $this->assertSame(2, $row['sync_lag'], 'The counter is two changes behind the store feed.');
        $this->assertSame(30, $row['sync_pull_age_seconds']);
        $this->assertSame(120, $row['sync_push_age_seconds']);
        $this->assertSame(2, $row['sync_pending']);
        $this->assertSame(1, $row['sync_failures']);
        $this->assertSame(1, $row['sync_conflicts']);
        $this->assertNotNull($row['sync_reported_at']);
    }

    public function test_a_counter_that_never_reported_shows_blanks_rather_than_zeros(): void
    {
        $row = $this->row($this->listCounters());

        $this->assertNull($row['sync_pull_seq']);
        $this->assertNull($row['sync_lag']);
        $this->assertNull($row['sync_pending']);
        $this->assertNull($row['sync_failures']);
        $this->assertNull($row['sync_conflicts']);
    }

    public function test_the_heartbeat_stores_the_counters_sync_readings(): void
    {
        $this->actAsClaimedCounterOfRequestedStore();

        $this->postJson('/api/device-sessions/heartbeat', [
            'device_uuid' => 'uuid-sync-front',
            'counter_id' => $this->front->id,
            'counter_code' => 'C01',
            'store_id' => $this->store->id,
            'status' => 'Active',
            'sync' => [
                'pull_seq' => 41,
                'pull_age_seconds' => 15,
                'push_age_seconds' => 45,
                'pending' => 3,
                'failures' => 0,
                'conflicts' => 2,
            ],
        ])->assertOk();

        $session = DeviceSession::where('counter_id', $this->front->id)->latest('id')->first();
        $this->assertNotNull($session, 'The beat should have established the counter session.');
        $this->assertSame(41, $session->sync_pull_seq);
        $this->assertSame(15, $session->sync_pull_age_seconds);
        $this->assertSame(45, $session->sync_push_age_seconds);
        $this->assertSame(3, $session->sync_pending);
        $this->assertSame(0, $session->sync_failures);
        $this->assertSame(2, $session->sync_conflicts);
        $this->assertNotNull($session->sync_reported_at);
    }
}