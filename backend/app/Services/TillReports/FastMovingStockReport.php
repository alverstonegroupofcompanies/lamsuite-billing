<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/** Products ranked by units sold in the window, with daily velocity and stock cover (till row: FastMovingStockRow). */
class FastMovingStockReport extends SqlTillReport
{
    public function key(): string { return 'fast-moving-stock'; }

    public function defaultSort(): array { return ['total_units_sold', 'desc']; }

    protected function columns(): array
    {
        return [
            'product_id' => 'string', 'product_name' => 'string', 'generic_name' => 'string',
            'total_units_sold' => 'float', 'sales_frequency' => 'int', 'total_revenue' => 'float',
            'current_stock' => 'float', 'daily_velocity' => 'float', 'days_of_stock_cover' => 'int',
            'velocity_rank' => 'string',
        ];
    }

    protected function searchColumns(): array { return ['product_name', 'generic_name']; }

    protected function sums(): array { return ['total_units_sold', 'total_revenue']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $days = max(1, (int) ((strtotime($window['to']) - strtotime($window['from'])) / 86400) + 1);
        $s = ReportSql::sign('i');

        $sold = ReportSql::liveInvoices('i', $storeId, $window)
            ->join('invoice_items as ii', 'ii.invoice_id', '=', 'i.id')
            ->whereNotNull('ii.product_id')
            ->groupBy('ii.product_id')
            ->selectRaw("ii.product_id, SUM(" . ReportSql::linePacks() . " * {$s}) as units,
                COUNT(DISTINCT CASE WHEN i.module_key = 'invoice' THEN i.id END) as bills,
                SUM(COALESCE(ii.total_amount,0) * {$s}) as revenue");

        $stock = DB::table('product_batches')->where('store_id', $storeId)->groupBy('product_id')
            ->selectRaw('product_id, SUM(COALESCE(stock_qty,0)) as qty');

        $velocity = "ROUND(sd.units / {$days}.0, 2)";
        $onHand = 'COALESCE(st.qty, p.current_stock, 0)';

        return DB::table('products as p')
            ->joinSub($sold, 'sd', 'sd.product_id', '=', 'p.id')
            ->leftJoinSub($stock, 'st', 'st.product_id', '=', 'p.id')
            ->where('p.store_id', $storeId)
            ->where('sd.units', '>', 0)
            ->selectRaw("p.id as product_id, p.name as product_name, p.generic_name, sd.units as total_units_sold,
                sd.bills as sales_frequency, sd.revenue as total_revenue, {$onHand} as current_stock,
                {$velocity} as daily_velocity,
                CASE WHEN {$velocity} > 0 THEN ROUND({$onHand} / {$velocity}) ELSE 999 END as days_of_stock_cover,
                CASE WHEN sd.units >= 50 OR {$velocity} >= 2 THEN 'VERY FAST (A)'
                     WHEN sd.units >= 15 OR {$velocity} >= 0.5 THEN 'MODERATE (B)' ELSE 'REGULAR (C)' END as velocity_rank");
    }
}
