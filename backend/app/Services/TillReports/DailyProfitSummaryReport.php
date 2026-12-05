<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;

/** Sales, returns, cost and margin per day in the window (till row: DailyProfitSummaryRow). */
class DailyProfitSummaryReport extends SqlTillReport
{
    public function key(): string { return 'daily-profit-summary'; }

    public function defaultSort(): array { return ['date', 'desc']; }

    protected function columns(): array
    {
        return [
            'date' => 'date', 'bill_count' => 'int', 'gross_sales' => 'float', 'returns_amount' => 'float',
            'net_sales' => 'float', 'cogs_amount' => 'float', 'gross_profit' => 'float', 'margin_percent' => 'float',
        ];
    }

    protected function sums(): array { return ['bill_count', 'gross_sales', 'returns_amount', 'net_sales', 'cogs_amount', 'gross_profit']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $s = ReportSql::sign('i');
        $taxable = ReportSql::lineTaxable('ii.');
        $sale = "CASE WHEN i.module_key IN ('credit_note','sales_return') THEN 0 ELSE 1 END";
        $gross = "SUM({$taxable} * {$sale})";
        $returns = "SUM({$taxable} * (1 - {$sale}))";
        $cogs = 'SUM(' . ReportSql::lineCost() . " * {$s})";
        $net = "({$gross} - {$returns})";

        return ReportSql::liveInvoices('i', $storeId, $window)
            ->join('invoice_items as ii', 'ii.invoice_id', '=', 'i.id')
            ->leftJoin('products as pr', 'pr.id', '=', 'ii.product_id')
            ->leftJoin('product_batches as b', fn ($j) => $j->on('b.product_id', '=', 'ii.product_id')->on('b.batch_no', '=', 'ii.batch_no'))
            ->selectRaw("DATE(i.invoice_date) as date, COUNT(DISTINCT CASE WHEN {$sale} = 1 THEN i.id END) as bill_count,
                {$gross} as gross_sales, {$returns} as returns_amount, {$net} as net_sales, {$cogs} as cogs_amount,
                {$net} - {$cogs} as gross_profit,
                CASE WHEN {$net} > 0 THEN ROUND(({$net} - {$cogs}) * 100.0 / {$net}, 2) ELSE 0 END as margin_percent")
            ->groupByRaw('DATE(i.invoice_date)');
    }
}
