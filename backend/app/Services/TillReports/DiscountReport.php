<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;

/** Sales bills that carried a discount (till row: DiscountAnalysisRow). */
class DiscountReport extends SqlTillReport
{
    public function key(): string { return 'discount-report'; }

    public function defaultSort(): array { return ['discount_amount', 'desc']; }

    protected function columns(): array
    {
        return [
            'invoice_number' => 'string', 'invoice_date' => 'date', 'customer_name' => 'string',
            'gross_subtotal' => 'float', 'discount_amount' => 'float', 'discount_percent' => 'float',
            'grand_total' => 'float', 'payment_mode' => 'string',
        ];
    }

    protected function defaults(): array { return ['customer_name' => 'Walk-in Customer', 'payment_mode' => 'Cash']; }

    protected function searchColumns(): array { return ['invoice_number', 'customer_name']; }

    protected function sums(): array { return ['gross_subtotal', 'discount_amount', 'grand_total']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $gross = '(COALESCE(i.grand_total,0) + COALESCE(i.discount_total,0))';

        return ReportSql::liveInvoices('i', $storeId, $window)
            ->where('i.module_key', 'invoice')
            ->where('i.discount_total', '>', 0)
            ->selectRaw("i.invoice_number, i.invoice_date, i.customer_name, {$gross} as gross_subtotal,
                i.discount_total as discount_amount,
                CASE WHEN {$gross} > 0 THEN ROUND(i.discount_total * 100.0 / {$gross}, 1) ELSE 0 END as discount_percent,
                i.grand_total, i.payment_mode");
    }
}
