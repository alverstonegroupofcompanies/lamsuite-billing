<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/**
 * Batches in stock whose product has not sold for the dormancy period, as of
 * the window's end date (till row: SlowDeadStockRow). Never sold = 999 days.
 */
class SlowDeadStockReport extends SqlTillReport
{
    public function key(): string { return 'slow-dead-stock'; }

    public function rules(): array { return ['dormancy_days' => 'nullable|integer|min:1|max:3650']; }

    public function defaultSort(): array { return ['locked_capital', 'desc']; }

    protected function columns(): array
    {
        return [
            'product_id' => 'string', 'product_name' => 'string', 'batch_no' => 'string', 'expiry_date' => 'date',
            'stock_qty' => 'float', 'purchase_rate' => 'float', 'locked_capital' => 'float', 'last_sale_date' => 'date',
            'days_dormant' => 'int', 'dormancy_status' => 'string',
        ];
    }

    protected function defaults(): array { return ['last_sale_date' => 'Never']; }

    protected function searchColumns(): array { return ['product_name', 'batch_no']; }

    protected function sums(): array { return ['stock_qty', 'locked_capital']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $asOf = $window['to'];
        $threshold = (int) ($filters['dormancy_days'] ?? 30);

        $lastSale = DB::table('invoice_items as ii')
            ->join('invoices as i', 'i.id', '=', 'ii.invoice_id')
            ->where('i.store_id', $storeId)
            ->where('i.module_key', 'invoice')
            ->where(fn ($q) => $q->where('i.status', '!=', 'cancelled')->orWhereNull('i.status'))
            ->whereDate('i.invoice_date', '<=', $asOf)
            ->groupBy('ii.product_id')
            ->selectRaw('ii.product_id, MAX(i.invoice_date) as last_date');

        $idle = 'CASE WHEN ls.last_date IS NULL THEN 999 ELSE ' . ReportSql::daysUntil('ls.last_date') . ' END';
        $rate = 'COALESCE(NULLIF(b.purchase_rate, 0), COALESCE(p.sel_rate, 0) * 0.7)';

        return DB::table('product_batches as b')
            ->join('products as p', 'p.id', '=', 'b.product_id')
            ->leftJoinSub($lastSale, 'ls', 'ls.product_id', '=', 'b.product_id')
            ->where('b.store_id', $storeId)
            ->where('b.stock_qty', '>', 0)
            ->whereRaw("{$idle} >= ?", [$asOf, $threshold])
            ->selectRaw("p.id as product_id, p.name as product_name, b.batch_no, b.expiry_date, b.stock_qty,
                {$rate} as purchase_rate, b.stock_qty * {$rate} as locked_capital, ls.last_date as last_sale_date,
                {$idle} as days_dormant,
                CASE WHEN {$idle} >= 90 THEN 'DEAD STOCK (90D+)' WHEN {$idle} >= 60 THEN 'NON-MOVING (60D+)'
                     ELSE 'SLOW MOVING (30D+)' END as dormancy_status",
                [$asOf, $asOf, $asOf]);
    }
}
