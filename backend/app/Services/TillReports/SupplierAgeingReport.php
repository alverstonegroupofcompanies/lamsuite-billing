<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;

/**
 * What the store owes each supplier, by age, as of the window's end date
 * (till row: SupplierAgeingRow). Unpaid supplier bills only.
 */
class SupplierAgeingReport extends SqlTillReport
{
    public function key(): string { return 'supplier-ageing'; }

    public function defaultSort(): array { return ['total_payable', 'desc']; }

    protected function columns(): array
    {
        return [
            'supplier_id' => 'string', 'supplier_name' => 'string', 'phone' => 'string', 'days_0_to_30' => 'float',
            'days_31_to_60' => 'float', 'days_61_to_90' => 'float', 'days_91_plus' => 'float',
            'total_payable' => 'float', 'bill_count' => 'int', 'last_purchase_date' => 'date',
        ];
    }

    protected function defaults(): array { return ['supplier_name' => 'Supplier', 'phone' => '-']; }

    protected function searchColumns(): array { return ['supplier_name', 'phone']; }

    protected function sums(): array
    {
        return ['days_0_to_30', 'days_31_to_60', 'days_61_to_90', 'days_91_plus', 'total_payable', 'bill_count'];
    }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $due = '(COALESCE(p.grand_total,0) - COALESCE(p.paid_amount,0))';
        $age = ReportSql::daysUntil('p.invoice_date');
        $bucket = fn (string $cond) => "SUM(CASE WHEN {$cond} THEN {$due} ELSE 0 END)";
        $asOf = $window['to'];
        $key = 'COALESCE(CAST(p.supplier_id AS CHAR), ' . ReportSql::concat("'name:'", 'p.supplier_name') . ')';

        return ReportSql::livePurchases('p', $storeId)
            ->where(fn ($q) => $q->whereNotIn('p.module_key', ReportSql::PURCHASE_RETURN_KEYS)->orWhereNull('p.module_key'))
            ->whereDate('p.invoice_date', '<=', $asOf)
            ->whereRaw("{$due} > 0.005")
            ->leftJoin('parties as s', 's.id', '=', 'p.supplier_id')
            ->selectRaw("{$key} as supplier_id, MAX(COALESCE(p.supplier_name, s.name)) as supplier_name, MAX(s.phone) as phone,
                {$bucket("{$age} <= 30")} as days_0_to_30,
                {$bucket("{$age} BETWEEN 31 AND 60")} as days_31_to_60,
                {$bucket("{$age} BETWEEN 61 AND 90")} as days_61_to_90,
                {$bucket("{$age} > 90")} as days_91_plus,
                SUM({$due}) as total_payable, COUNT(*) as bill_count, MAX(p.invoice_date) as last_purchase_date",
                [$asOf, $asOf, $asOf, $asOf])
            ->groupByRaw($key);
    }
}
