<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;

/**
 * Quantity, cost and landed cost per product bought in the window, returns
 * netted off once (till row: ItemWisePurchaseRow). The till's own version
 * derived a line's tax from an already negated taxable value and negated it
 * again, so a return's tax was added to the cost instead of taken off.
 */
class ItemWisePurchaseReport extends SqlTillReport
{
    public function key(): string { return 'item-wise-purchase'; }

    public function defaultSort(): array { return ['landed_cost', 'desc']; }

    protected function columns(): array
    {
        return [
            'product_id' => 'string', 'product_name' => 'string', 'hsn_code' => 'string', 'pack_qty' => 'float',
            'free_qty' => 'float', 'total_units' => 'float', 'avg_purchase_rate' => 'float', 'discount_amount' => 'float',
            'taxable_amount' => 'float', 'total_tax' => 'float', 'total_cost' => 'float', 'charge_allocation' => 'float',
            'landed_cost' => 'float', 'supplier_count' => 'int',
        ];
    }

    protected function searchColumns(): array { return ['product_name', 'hsn_code']; }

    protected function sums(): array
    {
        return ['pack_qty', 'discount_amount', 'taxable_amount', 'total_tax', 'total_cost', 'charge_allocation', 'landed_cost'];
    }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $s = ReportSql::purchaseSign('p');
        $pack = 'COALESCE(pi.pack_qty, pi.qty, 0)';
        $taxable = "COALESCE(pi.taxable_amount, {$pack} * COALESCE(pi.purchase_rate,0) - COALESCE(pi.discount_amount,0))";
        $tax = 'COALESCE(NULLIF(COALESCE(pi.cgst_amount,0) + COALESCE(pi.sgst_amount,0) + COALESCE(pi.igst_amount,0), 0), pi.tax_amount, 0)';
        $units = "({$pack} * COALESCE(pi.units_per_pack, 1) + COALESCE(pi.loose_qty, 0))";
        // A debit note line is filed in base units; its packs are those of the line it returns.
        $packs = "CASE WHEN p.module_key IN ('purchase_return','debit_note')"
            . " THEN {$units} * 1.0 / COALESCE(NULLIF(opi.units_per_pack,0), NULLIF(pi.units_per_pack,0), 1)"
            . " ELSE {$pack} END";
        $key = 'COALESCE(CAST(pi.product_id AS CHAR), ' . ReportSql::concat("'name:'", 'pi.product_name') . ')';

        return ReportSql::livePurchases('p', $storeId)
            ->join('purchase_items as pi', 'pi.purchase_id', '=', 'p.id')
            ->leftJoin('products as pr', 'pr.id', '=', 'pi.product_id')
            ->leftJoin('purchase_items as opi', 'opi.id', '=', 'pi.original_purchase_item_id')
            ->whereDate('p.invoice_date', '>=', $window['from'])
            ->whereDate('p.invoice_date', '<=', $window['to'])
            ->selectRaw("{$key} as product_id, MAX(pi.product_name) as product_name,
                MAX(COALESCE(pi.hsn_code, pr.hsn_sac_code)) as hsn_code,
                SUM(({$packs}) * {$s}) as pack_qty, SUM(COALESCE(pi.free_qty,0) * {$s}) as free_qty,
                SUM({$units} * {$s}) as total_units,
                CASE WHEN SUM(({$packs}) * {$s}) > 0 THEN SUM({$taxable} * {$s}) / SUM(({$packs}) * {$s}) ELSE 0 END as avg_purchase_rate,
                SUM(COALESCE(pi.discount_amount,0) * {$s}) as discount_amount, SUM({$taxable} * {$s}) as taxable_amount,
                SUM({$tax} * {$s}) as total_tax, SUM(({$taxable} + {$tax}) * {$s}) as total_cost,
                SUM(COALESCE(pi.charge_allocation,0) * {$s}) as charge_allocation,
                SUM(({$taxable} + {$tax} + COALESCE(pi.charge_allocation,0)) * {$s}) as landed_cost,
                COUNT(DISTINCT p.supplier_id) as supplier_count")
            ->groupByRaw($key);
    }
}
