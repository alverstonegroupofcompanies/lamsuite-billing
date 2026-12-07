<?php

namespace App\Services\Masters;

use App\Events\StoreNotice;
use Throwable;

/**
 * Broadcast a store notice after master edits so open counters refresh within seconds (ONL-012).
 */
class MasterSyncNotifier
{
    public function notify(int $storeId, string $entityType, string $entityId, string $action = 'updated', array $meta = []): void
    {
        if (!$storeId) {
            return;
        }

        try {
            event(new StoreNotice($storeId, "{$entityType}.{$action}", $entityId));
        } catch (Throwable $e) {
            report($e);
        }
    }
}
