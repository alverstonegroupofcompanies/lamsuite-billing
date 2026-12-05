<?php

namespace App\Services\TillReports;

use App\Services\Reports\OutwardSalesService;

/**
 * The day's money by category and tender (till row: DailyCollectionRow), from
 * OutwardSalesService — the same figures the day close and dashboard use.
 */
class DailyCollectionReport extends ArrayTillReport
{
    public function key(): string { return 'daily-collection'; }

    public function defaultSort(): array { return ['category', 'asc']; }

    protected function keepsOwnOrder(): bool { return true; }

    protected function sortKeys(): array { return ['category']; }

    public function run(int $storeId, array $window, array $filters): array
    {
        $result = parent::run($storeId, $window, $filters);
        $result['summary'] = $this->summary ?? [];

        return $result;
    }

    private ?array $summary = null;

    protected function rows(int $storeId, array $window, array $filters): array
    {
        $sales = OutwardSalesService::forWindow($storeId, $window['from'], $window['to']);
        $t = $sales->tenders();
        $gst = $sales->gst();
        $gross = $sales->grossSales();
        $returns = $sales->totalReturns();
        $net = $sales->netSales();
        $collected = array_sum($t) ?: ($net ?: 1);
        $share = fn (float $v) => round($v * 100 / $collected, 1);
        $tax = (float) ($gst['cgst_amount'] ?? 0) + (float) ($gst['sgst_amount'] ?? 0) + (float) ($gst['igst_amount'] ?? 0);

        $this->summary = ['category' => 'TOTAL REVENUE', 'count' => $sales->billsCount(), 'amount' => round($net, 2), 'sharePercent' => 100];

        $row = fn (string $cat, int $count, float $amount, float $share, string $note) => [
            'category' => $cat, 'count' => $count, 'amount' => round($amount, 2), 'sharePercent' => $share, 'note' => $note,
        ];

        return [
            $row('Gross Retail Sales', $sales->billsCount(), $gross, 100, 'Total bill value issued before returns'),
            $row('Sales Returns & Refunds', $sales->returnsCount(), $returns == 0 ? 0 : -$returns,
                $gross > 0 ? -round($returns * 100 / $gross, 1) : 0, 'Customer return vouchers deducted'),
            $row('NET SALES (Revenue)', $sales->billsCount(), $net, 100, 'True net sales for statutory GST reporting'),
            $row('  ├─ Cash in Drawer', 0, (float) $t['cash'], $share((float) $t['cash']), 'Physical currency received in register'),
            $row('  ├─ UPI / QR Scan (PhonePe, GPay)', 0, (float) $t['upi'], $share((float) $t['upi']), 'Bank account instant credit'),
            $row('  ├─ Card (POS Terminal)', 0, (float) $t['card'], $share((float) $t['card']), 'Credit / Debit card swipes'),
            $row('  ├─ Bank Transfer / NEFT / IMPS', 0, (float) $t['bank_transfer'], $share((float) $t['bank_transfer']), 'Direct bank inward transfers'),
            $row('  ├─ Customer Credit (Udhari)', 0, (float) $t['credit'], $share((float) $t['credit']), 'Outstanding posted to customer ledger'),
            $row('  └─ Other Modes / Cheque', 0, (float) $t['other'], $share((float) $t['other']), 'Vouchers or adjustments'),
            $row('Total Tax Collected (CGST + SGST + IGST)', 0, $tax, $net > 0 ? round($tax * 100 / $net, 1) : 0, 'Statutory tax liability'),
            $row('Round-Off Adjustments', 0, $sales->roundOff(), 0, 'Paisa fractional rounding'),
        ];
    }
}
