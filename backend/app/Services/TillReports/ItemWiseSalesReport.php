<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;

/** Quantity, discount, tax and revenue per product in the window, returns netted off (till row: ItemWiseSalesRow). */
class ItemWiseSalesReport extends SqlTillReport
{
    public function key(): string { return 'item-wise-sales'; }

    public function defaultSort(): array { return ['total_revenue', 'desc']; }

    protected function columns(): array
    {
        return [
            'product_id' => 'string', 'product_name' => 'string', 'generic_name' => 'string', 'hsn_code' => 'string',
            'qty_sold' => 'float', 'loose_qty_sold' => 'float', 'free_qty_sold' => 'float', 'free_loose_qty_sold' => 'float',
            'discount_given' => 'float', 'taxable_amount' => 'float', 'total_tax' => 'float', 'total_revenue' => 'float',
            'avg_rate' => 'float',
        ];
    }

    protected function defaults(): array { return ['hsn_code' => '-']; }

    protected function searchColumns(): array { return ['product_name', 'hsn_code', 'generic_name']; }

    protected function sums(): array
    {
        return ['qty_sold', 'discount_given', 'taxable_amount', 'total_tax', 'total_revenue'];
    }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $s = ReportSql::sign('i');
        $tax = '(COALESCE(ii.cgst_amount,0) + COALESCE(ii.sgst_amount,0) + COALESCE(ii.igst_amount,0))';
        $key = 'COALESCE(CAST(ii.product_id AS CHAR), ' . ReportSql::concat("'name:'", 'ii.product_name') . ')';
        $units = "SUM(COALESCE(ii.qty,0) * {$s}) + CASE WHEN SUM(COALESCE(ii.loose_qty,0) * {$s}) > 0 THEN SUM(COALESCE(ii.loose_qty,0) * {$s}) ELSE 0 END";

        return ReportSql::liveInvoices('i', $storeId, $window)
            ->join('invoice_items as ii', 'ii.invoice_id', '=', 'i.id')
            ->leftJoin('products as pr', 'pr.id', '=', 'ii.product_id')
            ->selectRaw("{$key} as product_id, MAX(ii.product_name) as product_name, MAX(pr.generic_name) as generic_name,
                MAX(pr.hsn_sac_code) as hsn_code,
                SUM(COALESCE(ii.qty,0) * {$s}) as qty_sold, SUM(COALESCE(ii.loose_qty,0) * {$s}) as loose_qty_sold,
                SUM(COALESCE(ii.free_qty,0) * {$s}) as free_qty_sold, SUM(COALESCE(ii.free_loose_qty,0) * {$s}) as free_loose_qty_sold,
                SUM(COALESCE(ii.discount_amount,0) * {$s}) as discount_given,
                SUM((COALESCE(ii.total_amount,0) - {$tax}) * {$s}) as taxable_amount,
                SUM({$tax} * {$s}) as total_tax, SUM(COALESCE(ii.total_amount,0) * {$s}) as total_revenue,
                CASE WHEN ({$units}) > 0 THEN SUM(COALESCE(ii.total_amount,0) * {$s}) / ({$units}) ELSE 0 END as avg_rate")
            ->groupByRaw($key);
    }
}
