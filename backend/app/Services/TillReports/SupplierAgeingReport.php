<?php

namespace App\Services\TillReports;

/**
 * What the store owes each supplier, by age, as of the window's end date
 * (till row: SupplierAgeingRow). Unpaid supplier bills, less goods sent back.
 */
class SupplierAgeingReport extends ArrayTillReport
{
    private const BUCKETS = ['days_91_plus', 'days_61_to_90', 'days_31_to_60', 'days_0_to_30'];

    public function key(): string { return 'supplier-ageing'; }

    public function defaultSort(): array { return ['total_payable', 'desc']; }

    protected function sortKeys(): array
    {
        return ['supplier_name', ...array_reverse(self::BUCKETS), 'total_payable', 'bill_count', 'last_purchase_date'];
    }

    protected function searchColumns(): array { return ['supplier_name', 'phone']; }

    protected function sums(): array
    {
        return [...array_reverse(self::BUCKETS), 'total_payable', 'bill_count'];
    }

    protected function rows(int $storeId, array $window, array $filters): array
    {
        $documents = ReportSql::livePurchases('p', $storeId)
            ->whereDate('p.invoice_date', '<=', $window['to'])
            ->leftJoin('parties as s', 's.id', '=', 'p.supplier_id')
            ->orderBy('p.invoice_date')->orderBy('p.id')
            ->get(['p.supplier_id', 'p.supplier_name', 's.name as party_name', 's.phone', 'p.invoice_date',
                'p.grand_total', 'p.paid_amount', 'p.module_key', 'p.supplier_invoice_no', 'p.invoice_number']);

        $isReturn = fn ($d) => in_array($d->module_key, ReportSql::PURCHASE_RETURN_KEYS, true);
        $keyOf = fn ($d) => $d->supplier_id !== null ? (string) $d->supplier_id : 'name:' . $d->supplier_name;

        $bills = $documents->reject($isReturn)->values();
        $due = $bills->map(fn ($b) => max(0.0, round((float) $b->grand_total - (float) $b->paid_amount, 2)))->all();

        // A return comes off the bill it names; what that bill no longer owes comes off the
        // supplier's oldest one.
        $take = function (int $i, float $amount) use (&$due): float {
            $used = min($due[$i], $amount);
            $due[$i] = round($due[$i] - $used, 2);

            return round($amount - $used, 2);
        };
        $spare = [];
        foreach ($documents->filter($isReturn) as $note) {
            $left = abs((float) $note->grand_total);
            foreach ($bills as $i => $bill) {
                if ($keyOf($bill) === $keyOf($note)
                    && in_array($note->supplier_invoice_no, array_filter([$bill->supplier_invoice_no, $bill->invoice_number]), true)) {
                    $left = $take($i, $left);
                }
            }
            $spare[$keyOf($note)] = ($spare[$keyOf($note)] ?? 0) + $left;
        }
        foreach ($bills as $i => $bill) {
            $spare[$keyOf($bill)] = $take($i, $spare[$keyOf($bill)] ?? 0);
        }

        $asOf = strtotime($window['to']);
        $rows = [];
        foreach ($bills as $i => $bill) {
            $key = $keyOf($bill);
            $owed = $due[$i];
            if ($owed <= 0.005) {
                continue;
            }

            $date = substr((string) $bill->invoice_date, 0, 10);
            $age = (int) round(($asOf - strtotime($date)) / 86400);
            $bucket = $age > 90 ? 'days_91_plus' : ($age > 60 ? 'days_61_to_90' : ($age > 30 ? 'days_31_to_60' : 'days_0_to_30'));

            $rows[$key] ??= [
                'supplier_id' => $key,
                'supplier_name' => (string) ($bill->supplier_name ?: ($bill->party_name ?: 'Supplier')),
                'phone' => (string) ($bill->phone ?: '-'),
                'days_0_to_30' => 0.0, 'days_31_to_60' => 0.0, 'days_61_to_90' => 0.0, 'days_91_plus' => 0.0,
                'total_payable' => 0.0, 'bill_count' => 0, 'last_purchase_date' => $date,
            ];
            $rows[$key][$bucket] = round($rows[$key][$bucket] + $owed, 2);
            $rows[$key]['total_payable'] = round($rows[$key]['total_payable'] + $owed, 2);
            $rows[$key]['bill_count']++;
            $rows[$key]['last_purchase_date'] = max($rows[$key]['last_purchase_date'], $date);
        }

        return array_values($rows);
    }
}
