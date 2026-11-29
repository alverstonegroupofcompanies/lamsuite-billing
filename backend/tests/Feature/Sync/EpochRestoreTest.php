<?php

namespace Tests\Feature\Sync;

use App\Models\BackupRun;
use App\Models\Store;
use App\Models\StoreSyncState;
use App\Models\SyncEpoch;
use App\Models\User;
use App\Services\Backup\DatabaseBackupService;
use App\Services\Sync\SyncEpochService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-007 / T7.5: a restore rewinds the data behind cursors the tills already
 * hold, so every store's epoch moves. A till that pulls with its old epoch is
 * told to resync; a restore that fails changes nothing.
 */
class EpochRestoreTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Store $other;
    private User $admin;
    private FakeRestoreService $backups;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create(['name' => 'Epoch Store', 'code' => 'EPO-01', 'is_active' => true]);
        $this->other = Store::create(['name' => 'Second Store', 'code' => 'EPO-02', 'is_active' => true]);

        StoreSyncState::create([
            'store_id' => $this->store->id,
            'last_seq' => 42,
            'epoch' => 3,
            'compacted_through_seq' => 20,
        ]);
        StoreSyncState::create([
            'store_id' => $this->other->id,
            'last_seq' => 7,
            'epoch' => 1,
            'compacted_through_seq' => 0,
        ]);

        $this->admin = User::create([
            'name' => 'Super Admin',
            'email' => 'restore@epoch.in',
            'password' => bcrypt('password123'),
            'role' => 'super_admin',
            'store_id' => $this->store->id,
        ]);

        $this->backups = new FakeRestoreService();
        $this->app->instance(DatabaseBackupService::class, $this->backups);
        config(['backup.path' => storage_path('framework/testing/epoch-' . uniqid())]);
    }

    public function test_bumping_writes_a_new_epoch_and_clears_the_compaction_floor(): void
    {
        $epochs = app(SyncEpochService::class)->bumpAll('restore', $this->admin->id);

        $this->assertSame([$this->store->id => 4, $this->other->id => 2], $epochs);

        $state = StoreSyncState::find($this->store->id);
        $this->assertSame(4, $state->epoch);
        $this->assertSame(0, $state->compacted_through_seq, 'A floor carved in the old lineage cannot hold back the new one.');
        $this->assertSame(42, $state->last_seq);

        $row = SyncEpoch::where('store_id', $this->store->id)->where('epoch', 4)->first();
        $this->assertNotNull($row);
        $this->assertSame('restore', $row->reason);
        $this->assertSame($this->admin->id, (int) $row->created_by);
    }

    public function test_a_till_holding_the_old_epoch_is_told_to_resync(): void
    {
        app(SyncEpochService::class)->bumpAll('restore', $this->admin->id);

        $this->actAsClaimedCounterOfRequestedStore();
        $this->withHeader('X-Store-Id', (string) $this->store->id);

        $res = $this->getJson('/api/sync/pull?types[]=product&epoch=3&cursors[product]=5')->assertStatus(200);

        $this->assertSame([['type' => 'product', 'reason' => 'epoch_mismatch']], $res->json('resync_required'));
    }

    public function test_restoring_a_backup_bumps_the_epoch_and_returns_it(): void
    {
        $run = $this->backups->create('manual');

        $this->actingAs($this->admin, 'sanctum')
            ->postJson("/api/admin/settings/backups/{$run->id}/restore", ['confirmation' => $run->filename])
            ->assertOk()
            ->assertJsonPath('success', true)
            ->assertJsonPath("sync_epochs.{$this->store->id}", 4)
            ->assertJsonPath("sync_epochs.{$this->other->id}", 2);

        $this->assertSame(4, StoreSyncState::find($this->store->id)->epoch);
    }

    public function test_a_failed_restore_leaves_every_epoch_alone(): void
    {
        $run = $this->backups->create('manual');
        $this->backups->fail = true;

        $this->actingAs($this->admin, 'sanctum')
            ->postJson("/api/admin/settings/backups/{$run->id}/restore", ['confirmation' => $run->filename])
            ->assertStatus(422);

        $this->assertSame(3, StoreSyncState::find($this->store->id)->epoch);
        $this->assertSame(0, SyncEpoch::count());
    }
}

class FakeRestoreService extends DatabaseBackupService
{
    public bool $fail = false;

    public function supportsSnapshots(): bool
    {
        return true;
    }

    public function supportsRestore(): bool
    {
        return true;
    }

    public function create(string $kind = 'manual', ?int $userId = null, ?string $notes = null): BackupRun
    {
        $filename = 'epoch-' . uniqid() . '.sqlite.gz';

        return BackupRun::create([
            'filename' => $filename,
            'disk_path' => $filename,
            'size_bytes' => 0,
            'sha256' => str_repeat('0', 64),
            'kind' => $kind,
            'status' => 'completed',
            'started_at' => now(),
            'finished_at' => now(),
            'created_by' => $userId,
            'notes' => $notes,
        ]);
    }

    public function restore(BackupRun $run): BackupRun
    {
        if ($this->fail) {
            throw new \RuntimeException('Snapshot is corrupt.');
        }

        return $run;
    }
}