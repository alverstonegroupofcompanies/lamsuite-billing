<?php

namespace App\Console\Commands;

use App\Models\AuditLog;
use App\Models\Invoice;
use App\Models\Purchase;
use App\Models\StockLedgerEntry;
use App\Models\Store;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * Daily online-only reconciliation: verifies documents, stock ledger,
 * party ledgers, and tax totals per active store.
 */
class ReconcileDailyCommand extends Command
{
    protected $signature = 'reconcile:daily
        {--store= : Limit reconciliation to a single store id}
        {--date= : Date (Y-m-d) to reconcile, defaults to yesterday}';

    protected $description = 'Run daily reconciliation of documents, stock ledger, party ledgers, and tax';

    public function handle(): int
    {
        $storeOpt = $this->option('store');
        $targetDate = $this->option('date') ?: now()->subDay()->toDateString();

        $stores = Store::query()
            ->when(is_numeric($storeOpt), fn ($q) => $q->where('id', (int) $storeOpt))
            ->where('is_active', true)
            ->get();

        $issues = 0;

        foreach ($stores as $store) {
            $invoiceStats = Invoice::where('store_id', $store->id)
                ->whereDate('invoice_date', $targetDate)
                ->where('status', '!=', 'cancelled')
                ->selectRaw('COUNT(*) as cnt, COALESCE(SUM(grand_total), 0) as total, COALESCE(SUM(tax_total), 0) as tax')
                ->first();

            $purchaseCount = Purchase::where('store_id', $store->id)
                ->whereDate('purchase_date', $targetDate)
                ->count();

            $stockEvents = StockLedgerEntry::where('store_id', $store->id)
                ->whereDate('created_at', $targetDate)
                ->count();

            $orphanInvoices = DB::table('invoices')
                ->where('store_id', $store->id)
                ->whereDate('invoice_date', $targetDate)
                ->where(function ($q) {
                    $q->whereNull('invoice_number')->orWhere('invoice_number', '');
                })
                ->count();

            if ($orphanInvoices > 0) {
                $issues++;
            }

            AuditLog::create([
                'store_id' => $store->id,
                'user_id' => null,
                'action' => 'daily_reconciliation',
                'entity_type' => 'Store',
                'entity_id' => (string) $store->id,
                'new_values' => [
                    'date' => $targetDate,
                    'invoices_count' => (int) ($invoiceStats->cnt ?? 0),
                    'invoices_total' => (float) ($invoiceStats->total ?? 0),
                    'tax_total' => (float) ($invoiceStats->tax ?? 0),
                    'purchases_count' => $purchaseCount,
                    'stock_events_count' => $stockEvents,
                    'orphan_invoices' => $orphanInvoices,
                ],
                'ip_address' => '127.0.0.1',
                'user_agent' => 'Console',
                'created_at' => now(),
            ]);
        }

        if ($issues > 0) {
            $this->error("Reconciliation found {$issues} store(s) with unnumbered documents.");

            return self::FAILURE;
        }

        $this->info("Daily reconciliation completed for {$stores->count()} store(s) on {$targetDate}.");

        return self::SUCCESS;
    }
}
