<?php

namespace App\Console\Commands;

use App\Models\ChangeLog;
use App\Models\PriceListItem;
use App\Models\Store;
use App\Services\Sync\ChangeFeedWriter;
use App\Services\Sync\SyncEntityRegistry;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Gives a store that predates the feed a coherent floor: one snapshot row per
 * entity, in id order, resumable and safe to re-run.
 */
class BackfillSyncFeedCommand extends Command
{
    protected $signature = 'sync:backfill-feed
        {--store= : Only this store id}
        {--dry-run : Count what would be written without writing}
        {--chunk=500 : Rows read per batch}';

    protected $description = 'Seed the change feed with one snapshot per existing synced row';

    public function handle(ChangeFeedWriter $writer): int
    {
        $storeIds = $this->option('store')
            ? [(int) $this->option('store')]
            : Store::query()->orderBy('id')->pluck('id')->map(fn ($id) => (int) $id)->all();

        $dryRun = (bool) $this->option('dry-run');
        $chunk = max(50, (int) $this->option('chunk'));
        $written = 0;

        foreach (SyncEntityRegistry::all() as $type => $class) {
            $probe = new $class();
            $table = $probe->getTable();
            $hasStoreColumn = Schema::hasColumn($table, 'store_id');

            if (!$hasStoreColumn && !$probe instanceof PriceListItem) {
                $this->warn("Skipped {$type}: no way to resolve its store.");
                continue;
            }

            foreach ($storeIds as $storeId) {
                $query = $probe->newQuery()->orderBy($probe->getKeyName());

                if ($hasStoreColumn) {
                    $query->where('store_id', $storeId);
                } else {
                    $query->whereHas('priceList', fn ($list) => $list->where('store_id', $storeId));
                }

                $query->chunkById($chunk, function ($rows) use ($writer, $type, $table, $dryRun, &$written) {
                    foreach ($rows as $row) {
                        $storeId = $writer->storeIdForModel($row);
                        if ($storeId === null) {
                            continue;
                        }

                        $version = (int) ($row->getAttribute('version') ?? 0);
                        if ($version < 1) {
                            if (!$dryRun) {
                                DB::table($table)->where('id', $row->getKey())->update(['version' => 1]);
                            }
                            $row->setAttribute('version', 1);
                            $version = 1;
                        }

                        $already = ChangeLog::where('store_id', $storeId)
                            ->where('entity_type', $type)
                            ->where('entity_id', (string) $row->getKey())
                            ->where('op', 'snapshot')
                            ->exists();

                        if ($already) {
                            continue;
                        }

                        if (!$dryRun) {
                            $writer->append(
                                $storeId,
                                $type,
                                (string) $row->getKey(),
                                'snapshot',
                                $version,
                                $writer->payloadFor($row),
                                null,
                                ['actor_type' => 'system']
                            );
                        }

                        $written++;
                    }
                }, $probe->getKeyName());
            }
        }

        $this->info(($dryRun ? 'Would write' : 'Wrote') . " {$written} snapshot change(s).");

        return self::SUCCESS;
    }
}