<?php

namespace App\Services\Sync;

use App\Models\StoreSyncState;
use App\Models\SyncEpoch;
use Illuminate\Support\Facades\DB;

/**
 * SYNC-007 / T7.5: a restore puts different data behind the sequence numbers
 * the tills already hold. Moving the epoch retires every cursor at once; the
 * floor is cleared because it was carved in the lost lineage.
 */
class SyncEpochService
{
    /**
     * @return array<int, int> store id => new epoch
     */
    public function bumpAll(string $reason, ?int $actorId = null): array
    {
        return DB::transaction(function () use ($reason, $actorId) {
            $epochs = [];

            foreach (StoreSyncState::query()->lockForUpdate()->get() as $state) {
                $epoch = ((int) $state->epoch) + 1;

                $state->update([
                    'epoch' => $epoch,
                    'compacted_through_seq' => 0,
                ]);

                SyncEpoch::create([
                    'store_id' => $state->store_id,
                    'epoch' => $epoch,
                    'reason' => $reason,
                    'created_by' => $actorId,
                ]);

                $epochs[(int) $state->store_id] = $epoch;
            }

            return $epochs;
        });
    }
}