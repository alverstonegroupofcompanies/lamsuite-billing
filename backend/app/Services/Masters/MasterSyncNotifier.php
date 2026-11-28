<?php

namespace App\Services\Masters;

use App\Models\SyncEvent;
use Throwable;

/**
 * Tell the counters already open against a store that its masters moved.
 *
 * A till reacts to a `product` notice by pulling products, batches and parties in
 * the same request, so one event per edit is enough. Without the notice, a rate or
 * a stock row changed in the panel stays invisible on the till until it restarts.
 */
class MasterSyncNotifier
{
    /**
     * @param array<string, mixed> $meta written into the event payload
     */
    public function notify(int $storeId, string $entityType, string $entityId, string $action = 'updated', array $meta = []): void
    {
        if (!$storeId) {
            return;
        }

        try {
            SyncEvent::create([
                'store_id' => $storeId,
                'entity_type' => $entityType,
                'entity_id' => $entityId,
                'action' => $action,
                'client_version' => 1,
                'server_version' => 1,
                'status' => 'resolved',
                'client_data' => $meta ?: ['source' => 'masters'],
                'server_data' => null,
            ]);
        } catch (Throwable $e) {
            // The master row is already committed. A till that waits for its next
            // boot pull is a better outcome than failing the operator's edit.
            report($e);
        }
    }
}
