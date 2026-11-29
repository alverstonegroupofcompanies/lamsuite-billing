<?php

namespace App\Services\Sync;

use App\Models\ChangeLog;
use App\Models\CompanySetting;
use App\Models\DeviceSession;
use App\Models\StoreSyncState;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * SYNC-006 / T7.4: trims the change feed to the retention window, stopping at
 * the lowest cursor any counter has reported inside that window. A counter
 * silent for longer than the window is no longer waited for: its next pull is
 * answered with a resync rather than an empty page.
 */
class SyncRetentionService
{
    public const DEFAULT_DAYS = 30;
    public const MIN_DAYS = 7;
    public const MAX_DAYS = 90;

    public function retentionDays(int $storeId): int
    {
        $sync = CompanySetting::where('store_id', $storeId)->where('key', 'sync')->first()?->value;
        $days = is_array($sync) && is_numeric($sync['retention_days'] ?? null)
            ? (int) $sync['retention_days']
            : self::DEFAULT_DAYS;

        return max(self::MIN_DAYS, min(self::MAX_DAYS, $days));
    }

    /**
     * @return array{floor: int, deleted: int, held_back: bool, resync_marked: int}
     */
    public function compact(int $storeId, ?int $days = null, ?Carbon $now = null): array
    {
        $days = $days ?? $this->retentionDays($storeId);
        $cutoff = ($now ?? Carbon::now())->copy()->subDays($days);

        return DB::transaction(function () use ($storeId, $cutoff) {
            $ageFloor = (int) (ChangeLog::where('store_id', $storeId)
                ->where('created_at', '<', $cutoff)
                ->max('seq') ?? 0);

            $activeFloor = DeviceSession::where('store_id', $storeId)
                ->whereNotNull('sync_pull_seq')
                ->where('sync_reported_at', '>=', $cutoff)
                ->min('sync_pull_seq');

            $heldBack = $activeFloor !== null && (int) $activeFloor < $ageFloor;
            $floor = $heldBack ? (int) $activeFloor : $ageFloor;

            $current = (int) (StoreSyncState::find($storeId)?->compacted_through_seq ?? 0);
            $floor = max($floor, $current);

            $deleted = 0;
            if ($floor > 0) {
                $deleted = ChangeLog::where('store_id', $storeId)->where('seq', '<=', $floor)->delete();
            }

            if ($floor !== $current && StoreSyncState::where('store_id', $storeId)->exists()) {
                StoreSyncState::where('store_id', $storeId)->update(['compacted_through_seq' => $floor]);
            }

            // A cursor the floor has passed can never be served; those counters
            // (silent past the window) will be told to resync on their next pull.
            $resyncMarked = DeviceSession::where('store_id', $storeId)
                ->whereNotNull('sync_pull_seq')
                ->where('sync_pull_seq', '<', $floor)
                ->count();

            return [
                'floor' => $floor,
                'deleted' => $deleted,
                'held_back' => $heldBack,
                'resync_marked' => $resyncMarked,
            ];
        });
    }
}