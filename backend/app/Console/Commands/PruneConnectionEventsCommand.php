<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class PruneConnectionEventsCommand extends Command
{
    protected $signature = 'connection-events:prune {--days=30 : Retention window in days}';

    protected $description = 'Prune old counter_connection_events rows beyond the retention window';

    public function handle(): int
    {
        if (! Schema::hasTable('counter_connection_events')) {
            $this->info('counter_connection_events table does not exist.');

            return self::SUCCESS;
        }

        $days = max(1, (int) $this->option('days'));
        $cutoff = now()->subDays($days);

        $deleted = DB::table('counter_connection_events')
            ->where('occurred_at', '<', $cutoff)
            ->delete();

        $this->info("Pruned {$deleted} connection event(s) older than {$days} day(s).");

        return self::SUCCESS;
    }
}
