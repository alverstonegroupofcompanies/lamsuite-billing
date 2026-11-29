<?php

namespace Tests\Feature\Sync;

use App\Models\ChangeLog;
use App\Models\Party;
use App\Models\Store;
use App\Models\SyncEntityAlias;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-101 (R4): a merge is its own change, and the loser's id is aliased so a
 * queued document that still names it can be re-pointed instead of duplicated.
 */
class MergeFeedTest extends TestCase
{
    use RefreshDatabase;

    public function test_merging_duplicates_records_the_merge_and_the_alias(): void
    {
        $store = Store::create([
            'name' => 'Merge Store', 'code' => 'MRG-01', 'state_code' => '32',
            'is_active' => true, 'version' => 1, 'store_type' => 'pharmacy',
        ]);

        $admin = User::create([
            'name' => 'Owner', 'email' => 'owner@merge.in', 'password' => bcrypt('password123'),
            'role' => 'store_owner', 'store_id' => $store->id,
        ]);

        $primary = Party::create(['store_id' => $store->id, 'type' => 'customer', 'name' => 'Rahul Sharma', 'phone' => '9876543210']);
        $duplicate = Party::create(['store_id' => $store->id, 'type' => 'customer', 'name' => 'Rahul S.', 'phone' => '9876543211']);

        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/masters/merge', [
            'entity_type' => 'party',
            'primary_id' => $primary->id,
            'duplicate_id' => $duplicate->id,
            'reason' => 'Same person entered twice',
        ])->assertStatus(200);

        $alias = SyncEntityAlias::where('store_id', $store->id)
            ->where('entity_type', 'party')
            ->where('from_id', (string) $duplicate->id)
            ->sole();

        $this->assertSame((string) $primary->id, $alias->to_id);

        $merged = ChangeLog::where('entity_type', 'party')
            ->where('entity_id', (string) $duplicate->id)
            ->where('op', 'merged')
            ->sole();

        $this->assertSame($store->id, (int) $merged->store_id);
        $this->assertSame((string) $primary->id, (string) ($merged->payload['merged_into'] ?? ''));
    }
}