<?php

namespace App\Console\Commands;

use App\Models\Store;
use App\Services\Sync\SyncRetentionService;
use Illuminate\Console\Command;

/**
 * SYNC-006 / T7.4: nightly feed trimming. Each store stops at the retention
 * window unless a counter reported inside it, in which case that counter's
 * cursor is the floor.
 */
class SyncCompactCommand extends Command
{
    protected $signature = 'sync:compact
        {--store= : Only this store id}
        {--days= : Override the store\'s retention setting}';

    protected $description = 'Trim each store\'s change feed to its retention window without passing an active counter';

    public function handle(SyncRetentionService $retention): int
    {
        $storeIds = $this->option('store')
            ? [(int) $this->option('store')]
            : Store::query()->orderBy('id')->pluck('id')->map(fn ($id) => (int) $id)->all();

        $days = $this->option('days') !== null ? (int) $this->option('days') : null;

        foreach ($storeIds as $storeId) {
            if (!Store::whereKey($storeId)->exists()) {
                $this->warn("Skipped store {$storeId}: it does not exist.");
                continue;
            }

            $result = $retention->compact($storeId, $days);

            $held = $result['held_back'] ? ', held by an active counter' : '';
            $marked = $result['resync_marked'] > 0 ? ", {$result['resync_marked']} counter(s) to resync" : '';
            $this->info("Store {$storeId}: floor {$result['floor']}, {$result['deleted']} row(s) deleted{$held}{$marked}");
        }

        return self::SUCCESS;
    }
}