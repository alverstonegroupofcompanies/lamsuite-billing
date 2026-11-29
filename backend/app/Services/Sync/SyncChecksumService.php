<?php

namespace App\Services\Sync;

use App\Models\StoreSyncState;
use Illuminate\Support\Carbon;

/**
 * SYN-004 / T7.2: one implementation of "what should this store's rows look
 * like", shared by the till-facing checksums endpoint and the daily deep check,
 * so the two can never disagree about what they are comparing.
 */
class SyncChecksumService
{
    public function forStore(int $storeId, array $types, int $days = 30): array
    {
        $days = max(1, min(3650, $days));
        $since = Carbon::now()->subDays($days);
        $types = array_values(array_intersect($types, array_keys(SyncEntityRegistry::all())));

        $sums = [];
        foreach ($types as $type) {
            $model = SyncEntityRegistry::modelClass($type);
            $query = $model::query();

            if ($type === 'price_list_item') {
                $query->whereHas('priceList', fn ($q) => $q->where('store_id', $storeId));
            } elseif ($type === 'lookup') {
                // Shared heads are global reference data; store rows ride along.
                $query->where(fn ($q) => $q->where('store_id', $storeId)->orWhereNull('store_id'));
            } else {
                $query->where('store_id', $storeId);
            }

            $pairs = $query
                ->where('updated_at', '>=', $since)
                ->orderBy('id')
                ->get(['id', 'version'])
                ->map(fn ($row) => $row->id . ':' . (int) $row->version)
                ->all();

            $sums[$type] = [
                'count' => count($pairs),
                'hash' => hash('sha256', implode("\n", $pairs)),
            ];
        }

        $state = StoreSyncState::find($storeId);

        return [
            'epoch' => $state?->epoch ?? 1,
            'window_days' => $days,
            'types' => $sums,
        ];
    }

    /** All registry types, for a check that has no narrower question. */
    public function allTypes(): array
    {
        return array_keys(SyncEntityRegistry::all());
    }
}