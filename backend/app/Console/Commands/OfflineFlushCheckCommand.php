<?php

namespace App\Console\Commands;

use App\Services\Sync\OfflineFlushGate;
use Illuminate\Console\Command;

/**
 * PART 4 / T0.4 / T7.4: before a store switches to online-only numbering, the work
 * it still owes is listed. Nothing is deleted or pushed here — an outstanding item
 * fails the check, and the same gate makes `numbering:migrate` refuse that store.
 *
 * A till already on the online-only build has no queue to flush: unsent items can
 * only come from an older build, so they are cleared on that build or carried in by
 * hand before the switch.
 */
class OfflineFlushCheckCommand extends Command
{
    protected $signature = 'offline:flush-check
        {--store= : Limit the check to one store id}
        {--json : Print the report as JSON}';

    protected $description = 'List counters whose last heartbeat reported unsent offline work and writes with no verdict';

    public function handle(OfflineFlushGate $gate): int
    {
        $storeId = $this->option('store');
        $rows = $gate->unresolved($storeId === null || !is_numeric($storeId) ? null : (int) $storeId);

        if ($this->option('json')) {
            $this->line(json_encode($rows, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
        } elseif ($rows === []) {
            $this->info('No counter reports unsent offline work, and no write is waiting for a verdict.');
        } else {
            $this->table(
                ['Store', 'Kind', 'Counter', 'App version', 'Pending', 'Last report', 'Resolve by'],
                array_map(fn (array $row) => [
                    $row['store_id'],
                    $row['kind'],
                    $row['counter'] ?? ('#' . $row['counter_id']),
                    $row['app_version'] ?? '—',
                    $row['pending'],
                    $row['reported_at'],
                    $row['resolution'],
                ], $rows)
            );

            $this->warn(count($rows) . ' outstanding item(s). Resolve them before numbering:migrate switches this store.');
        }

        return $rows === [] ? self::SUCCESS : self::FAILURE;
    }
}
