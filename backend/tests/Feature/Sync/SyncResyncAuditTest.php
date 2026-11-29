<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use App\Models\Counter;
use App\Models\CounterSyncCommand;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYN-002 / T6.7 — an owner asks one counter to re-fetch one entity type, the
 * request is audited, the till hears about it on its next heartbeat and says
 * when the reload started and how it ended.
 */
class SyncResyncAuditTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Counter $front;
    private User $owner;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create(['name' => 'Resync Store', 'code' => 'RSY-01', 'state_code' => '32', 'is_active' => true]);
        $this->owner = User::create([
            'name' => 'Owner', 'email' => 'owner@resync.in', 'password' => bcrypt('password123'),
            'role' => 'store_owner', 'store_id' => $this->store->id,
        ]);
        $this->front = Counter::create([
            'store_id' => $this->store->id, 'counter_code' => 'C01',
            'counter_name' => 'Front Counter', 'status' => 'active', 'device_uuid' => 'uuid-resync-front',
        ]);
    }

    private function requestResync(array $body)
    {
        return $this->actingAs($this->owner, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->postJson("/api/admin/counters/{$this->front->id}/resync", $body);
    }

    public function test_an_owner_requests_one_type_and_the_request_is_audited(): void
    {
        $res = $this->requestResync(['type' => 'product'])->assertCreated();

        $command = CounterSyncCommand::find($res->json('command.id'));
        $this->assertNotNull($command);
        $this->assertSame($this->store->id, (int) $command->store_id);
        $this->assertSame($this->front->id, (int) $command->counter_id);
        $this->assertSame('product', $command->entity_type);
        $this->assertSame('pending', $command->status);
        $this->assertSame($this->owner->id, (int) $command->requested_by);

        $audit = AuditLog::where('action', 'sync.resync_requested')->latest('id')->first();
        $this->assertNotNull($audit, 'Requesting a resync must leave an audit row.');
        $this->assertSame('Counter', $audit->entity_type);
        $this->assertSame((string) $this->front->id, $audit->entity_id);
        $this->assertSame('product', $audit->new_values['type'] ?? null);
    }

    public function test_a_type_the_feed_does_not_know_is_refused(): void
    {
        $this->requestResync(['type' => 'ghost'])->assertStatus(422);

        $this->assertSame(0, CounterSyncCommand::count(), 'A refused request must not leave a command behind.');
    }

    public function test_a_full_reload_requires_explicit_confirmation(): void
    {
        $this->requestResync(['all' => true])->assertStatus(422);
        $this->assertSame(0, CounterSyncCommand::count());

        $res = $this->requestResync(['all' => true, 'confirm' => true])->assertCreated();
        $command = CounterSyncCommand::find($res->json('command.id'));
        $this->assertNotNull($command);
        $this->assertNull($command->entity_type, 'A full reload is the absence of a type.');
    }

    public function test_a_counter_cannot_ask_for_another_stores_counter(): void
    {
        $other = Store::create(['name' => 'Other Store', 'code' => 'RSY-02', 'state_code' => '32', 'is_active' => true]);
        $foreign = Counter::create([
            'store_id' => $other->id, 'counter_code' => 'C09',
            'counter_name' => 'Foreign Counter', 'status' => 'active',
        ]);

        $this->actingAs($this->owner, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->postJson("/api/admin/counters/{$foreign->id}/resync", ['type' => 'product'])
            ->assertNotFound();

        $this->assertSame(0, CounterSyncCommand::count());
    }

    public function test_the_till_is_told_on_its_heartbeat_and_acks_start_and_finish(): void
    {
        $command = CounterSyncCommand::create([
            'store_id' => $this->store->id,
            'counter_id' => $this->front->id,
            'entity_type' => 'product',
            'status' => 'pending',
            'requested_by' => $this->owner->id,
            'requested_at' => now(),
        ]);

        $this->actAsClaimedCounterOfRequestedStore();

        $beat = $this->postJson('/api/device-sessions/heartbeat', [
            'device_uuid' => 'uuid-resync-front',
            'counter_id' => $this->front->id,
            'counter_code' => 'C01',
            'store_id' => $this->store->id,
            'status' => 'Active',
        ])->assertOk();

        $delivered = collect($beat->json('sync_commands'));
        $this->assertTrue($delivered->contains(fn ($c) => (int) $c['id'] === $command->id && $c['type'] === 'product'));

        $this->postJson('/api/device-sessions/heartbeat', [
            'device_uuid' => 'uuid-resync-front',
            'counter_id' => $this->front->id,
            'counter_code' => 'C01',
            'store_id' => $this->store->id,
            'status' => 'Active',
            'sync_command_acks' => [['id' => $command->id, 'stage' => 'started']],
        ])->assertOk();

        $command->refresh();
        $this->assertSame('started', $command->status);
        $this->assertNotNull($command->started_at);

        $this->postJson('/api/device-sessions/heartbeat', [
            'device_uuid' => 'uuid-resync-front',
            'counter_id' => $this->front->id,
            'counter_code' => 'C01',
            'store_id' => $this->store->id,
            'status' => 'Active',
            'sync_command_acks' => [['id' => $command->id, 'stage' => 'finished', 'outcome' => 'ok']],
        ])->assertOk();

        $command->refresh();
        $this->assertSame('finished', $command->status);
        $this->assertSame('ok', $command->outcome);
        $this->assertNotNull($command->finished_at);
        $this->assertTrue(
            AuditLog::where('action', 'sync.resync_finished')
                ->where('entity_id', (string) $command->id)
                ->exists(),
            'The outcome of a resync belongs in the audit trail.'
        );

        $next = $this->postJson('/api/device-sessions/heartbeat', [
            'device_uuid' => 'uuid-resync-front',
            'counter_id' => $this->front->id,
            'counter_code' => 'C01',
            'store_id' => $this->store->id,
            'status' => 'Active',
        ])->assertOk();

        $this->assertSame([], $next->json('sync_commands'), 'A finished command is not handed out again.');
    }

    public function test_a_failed_outcome_is_recorded_as_such(): void
    {
        $command = CounterSyncCommand::create([
            'store_id' => $this->store->id,
            'counter_id' => $this->front->id,
            'entity_type' => 'product',
            'status' => 'started',
            'requested_by' => $this->owner->id,
            'requested_at' => now(),
            'started_at' => now(),
        ]);

        $this->actAsClaimedCounterOfRequestedStore();

        $this->postJson('/api/device-sessions/heartbeat', [
            'device_uuid' => 'uuid-resync-front',
            'counter_id' => $this->front->id,
            'counter_code' => 'C01',
            'store_id' => $this->store->id,
            'status' => 'Active',
            'sync_command_acks' => [['id' => $command->id, 'stage' => 'finished', 'outcome' => 'failed: network']],
        ])->assertOk();

        $command->refresh();
        $this->assertSame('failed', $command->status);
        $this->assertSame('failed: network', $command->outcome);
    }
}