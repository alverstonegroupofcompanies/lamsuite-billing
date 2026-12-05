<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;

/** What each customer owes, by age, as of the window's end date (till row: CustomerAgeingRow). */
class CustomerAgeingReport extends SqlTillReport
{
    public function key(): string { return 'customer-ageing'; }

    public function defaultSort(): array { return ['total_outstanding', 'desc']; }

    protected function columns(): array
    {
        return [
            'customer_id' => 'string', 'customer_name' => 'string', 'phone' => 'string', 'days_0_to_30' => 'float',
            'days_31_to_60' => 'float', 'days_61_plus' => 'float', 'total_outstanding' => 'float',
            'invoice_count' => 'int', 'last_invoice_date' => 'date',
        ];
    }

    protected function defaults(): array { return ['customer_name' => 'Customer', 'phone' => '-']; }

    protected function searchColumns(): array { return ['customer_name', 'phone']; }

    protected function sums(): array { return ['days_0_to_30', 'days_31_to_60', 'days_61_plus', 'total_outstanding', 'invoice_count']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $asOf = $window['to'];
        $due = '(COALESCE(i.grand_total,0) - COALESCE(i.paid_amount,0))';
        $age = ReportSql::daysUntil('i.invoice_date');
        $bucket = fn (string $cond) => "SUM(CASE WHEN {$cond} THEN {$due} ELSE 0 END)";
        $key = 'COALESCE(CAST(i.customer_id AS CHAR), ' . ReportSql::concat("'name:'", 'i.customer_name') . ')';

        return \Illuminate\Support\Facades\DB::table('invoices as i')
            ->leftJoin('parties as c', 'c.id', '=', 'i.customer_id')
            ->where('i.store_id', $storeId)
            ->where('i.module_key', 'invoice')
            ->where(fn ($q) => $q->where('i.status', '!=', 'cancelled')->orWhereNull('i.status'))
            ->whereDate('i.invoice_date', '<=', $asOf)
            ->whereRaw("{$due} > 0.005")
            ->selectRaw("{$key} as customer_id, MAX(COALESCE(NULLIF(i.customer_name,''), c.name)) as customer_name,
                MAX(COALESCE(NULLIF(i.customer_phone,''), c.phone)) as phone,
                {$bucket("{$age} <= 30")} as days_0_to_30, {$bucket("{$age} BETWEEN 31 AND 60")} as days_31_to_60,
                {$bucket("{$age} > 60")} as days_61_plus, SUM({$due}) as total_outstanding, COUNT(*) as invoice_count,
                MAX(i.invoice_date) as last_invoice_date", [$asOf, $asOf, $asOf])
            ->groupByRaw($key);
    }
}
