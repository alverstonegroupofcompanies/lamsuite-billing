<?php

namespace App\Console\Commands;

use App\Models\CompanySetting;
use App\Models\Store;
use App\Services\Sync\SyncChecksumService;
use Illuminate\Console\Command;

/**
 * SYN-004 / T7.2: the daily deep check. It records what the store's data should
 * checksum to, so a till's later comparison — or the owner — has a reference
 * point. It never writes, repairs or deletes a row itself.
 */
class SyncDeepCheckCommand extends Command
{
    protected $signature = 'sync:deep-check
        {--store= : Only this store id}
        {--days=30 : Window over which rows are counted}';

    protected $description = 'Record each store\'s per-type sync checksums for the admin health view';

    public function handle(SyncChecksumService $checksums): int
    {
        $storeIds = $this->option('store')
            ? [(int) $this->option('store')]
            : Store::query()->orderBy('id')->pluck('id')->map(fn ($id) => (int) $id)->all();

        $days = max(1, (int) $this->option('days'));

        foreach ($storeIds as $storeId) {
            if (!Store::whereKey($storeId)->exists()) {
                $this->warn("Skipped store {$storeId}: it does not exist.");
                continue;
            }

            $report = $checksums->forStore($storeId, $checksums->allTypes(), $days);
            $report['checked_at'] = now()->toIso8601String();

            CompanySetting::updateOrCreate(
                ['store_id' => $storeId, 'key' => 'sync_deep_check'],
                ['value' => $report, 'is_secret' => false]
            );

            $counts = collect($report['types'])->map(fn ($t) => "{$t['count']}")->implode(', ');
            $this->info("Store {$storeId}: {$counts}");
        }

        return self::SUCCESS;
    }
}