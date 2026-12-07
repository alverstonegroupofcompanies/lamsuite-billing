<?php

namespace App\Console\Commands;

use App\Models\Store;
use App\Services\Credit\CreditNotificationService;
use Illuminate\Console\Command;

class CreditSweepCommand extends Command
{
    protected $signature = 'credit:sweep {--store= : Limit sweep to one store ID}';
    protected $description = 'Recalculate customer credit statuses and dispatch deduplicated credit notifications';

    public function handle(CreditNotificationService $notifier): int
    {
        $storeId = $this->option('store');
        $stores = $storeId
            ? Store::whereKey((int) $storeId)->get()
            : Store::where('is_active', true)->get();

        $totalAlerts = 0;
        foreach ($stores as $store) {
            $res = $notifier->sweepStore($store);
            $totalAlerts += $res['notifications_created'];
        }

        $this->info("Credit sweep complete across {$stores->count()} store(s): {$totalAlerts} notification(s) created.");

        return self::SUCCESS;
    }
}
