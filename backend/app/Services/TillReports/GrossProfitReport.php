<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;

/** Revenue against cost per product in the window, returns netted (till row: GrossProfitRow). */
class GrossProfitReport extends SqlTillReport
{
    public function key(): string { return 'gross-profit-report'; }

    public function defaultSort(): array { return ['gross_profit', 'desc']; }

    protected function columns(): array
    {
        return [
            'product_id' => 'string', 'product_name' => 'string', 'qty_sold' => 'float', 'taxable_revenue' => 'float',
            'cost_of_goods_sold' => 'float', 'gross_profit' => 'float', 'profit_margin_percent' => 'float',
            'profit_status' => 'string',
        ];
    }

    protected function searchColumns(): array { return ['product_name']; }

    protected function sums(): array { return ['qty_sold', 'taxable_revenue', 'cost_of_goods_sold', 'gross_profit']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $s = ReportSql::sign('i');
        $rev = 'SUM(' . ReportSql::lineTaxable('ii.') . " * {$s})";
        $cogs = 'SUM(' . ReportSql::lineCost() . " * {$s})";
        $packs = 'SUM(' . ReportSql::linePacks() . " * {$s})";
        $margin = "CASE WHEN {$rev} > 0 THEN ROUND(({$rev} - {$cogs}) * 100.0 / {$rev}, 2) ELSE 0 END";
        $key = 'COALESCE(CAST(ii.product_id AS CHAR), ' . ReportSql::concat("'name:'", 'ii.product_name') . ')';

        return ReportSql::liveInvoices('i', $storeId, $window)
            ->join('invoice_items as ii', 'ii.invoice_id', '=', 'i.id')
            ->leftJoin('products as pr', 'pr.id', '=', 'ii.product_id')
            ->leftJoin('product_batches as b', fn ($j) => $j->on('b.product_id', '=', 'ii.product_id')->on('b.batch_no', '=', 'ii.batch_no'))
            ->selectRaw("{$key} as product_id, MAX(ii.product_name) as product_name, {$packs} as qty_sold,
                {$rev} as taxable_revenue, {$cogs} as cost_of_goods_sold, {$rev} - {$cogs} as gross_profit,
                {$margin} as profit_margin_percent,
                CASE WHEN {$rev} - {$cogs} < 0 THEN 'LOSS MAKING' WHEN {$margin} < 10 THEN 'LOW MARGIN (<10%)'
                     WHEN {$margin} >= 30 THEN 'HIGH MARGIN (>30%)' ELSE 'NORMAL MARGIN' END as profit_status")
            ->groupByRaw($key);
    }
}
