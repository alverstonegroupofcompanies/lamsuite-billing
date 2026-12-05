<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;

/**
 * Sales per customer in the window, returns netted off (till row:
 * CustomerWiseSalesRow). A bill without a customer record groups by the name
 * on the bill; one without either is the walk-in row.
 */
class CustomerWiseSalesReport extends SqlTillReport
{
    public function key(): string { return 'customer-wise-sales'; }

    public function defaultSort(): array { return ['total_spend', 'desc']; }

    protected function columns(): array
    {
        return [
            'customer_id' => 'string', 'customer_name' => 'string', 'phone' => 'string', 'gstin' => 'string',
            'invoice_count' => 'int', 'total_spend' => 'float', 'total_discount' => 'float',
            'avg_basket_value' => 'float', 'last_visit_date' => 'date',
        ];
    }

    protected function defaults(): array
    {
        return ['customer_name' => 'Counter Customer', 'phone' => '-', 'gstin' => '-'];
    }

    protected function searchColumns(): array { return ['customer_name', 'phone', 'gstin']; }

    protected function sums(): array { return ['invoice_count', 'total_spend', 'total_discount']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $sign = ReportSql::sign('i');
        $key = 'CASE WHEN i.customer_id IS NOT NULL THEN ' . ReportSql::concat("'id:'", 'CAST(i.customer_id AS CHAR)')
            . " WHEN i.customer_name IS NOT NULL AND i.customer_name <> '' THEN " . ReportSql::concat("'name:'", 'i.customer_name')
            . " ELSE 'walk_in' END";
        $isSale = "CASE WHEN i.module_key IN ('credit_note','sales_return') THEN 0 ELSE 1 END";

        return ReportSql::liveInvoices('i', $storeId, $window)
            ->leftJoin('parties as p', 'p.id', '=', 'i.customer_id')
            ->selectRaw("{$key} as customer_id,
                MAX(COALESCE(NULLIF(i.customer_name, ''), p.name)) as customer_name,
                MAX(COALESCE(NULLIF(i.customer_phone, ''), p.phone)) as phone,
                MAX(COALESCE(NULLIF(i.customer_gstin, ''), p.gstin)) as gstin,
                SUM({$isSale}) as invoice_count,
                SUM(COALESCE(i.grand_total, 0) * {$sign}) as total_spend,
                SUM(COALESCE(i.discount_total, 0) * {$sign}) as total_discount,
                CASE WHEN SUM({$isSale}) > 0 THEN SUM(COALESCE(i.grand_total, 0) * {$sign}) / SUM({$isSale}) ELSE 0 END as avg_basket_value,
                MAX(i.invoice_date) as last_visit_date")
            ->groupByRaw($key);
    }
}
