<?php

namespace App\Services\TillReports;

use App\Services\Gst\GstWorkingPaperService;

/** GSTR-3B sections as the till lists them (till row: Gstr3bRow), from the server's working paper. */
class Gstr3bSummaryReport extends ArrayTillReport
{
    public function key(): string { return 'gstr-3b-summary'; }

    public function defaultSort(): array { return ['section_key', 'asc']; }

    protected function keepsOwnOrder(): bool { return true; }

    protected function sortKeys(): array { return ['section_key']; }

    protected function rows(int $storeId, array $window, array $filters): array
    {
        $p = app(GstWorkingPaperService::class)->gstr3b([$storeId], $window['from'], $window['to']);
        $out = $p['outward'];
        $itc = $p['itc'];
        $net = $p['net_payable'];
        $nil = (float) ($out['nil_rated_taxable'] ?? 0);

        $row = fn (string $key, string $desc, float $taxable, float $igst, float $cgst, float $sgst, float $cess, ?float $total = null) => [
            'section_key' => $key,
            'section_description' => $desc,
            'taxable_value' => round($taxable, 2),
            'igst_amount' => round($igst, 2),
            'cgst_amount' => round($cgst, 2),
            'sgst_amount' => round($sgst, 2),
            'cess_amount' => round($cess, 2),
            'total_tax' => round($total ?? ($igst + $cgst + $sgst + $cess), 2),
        ];

        return [
            $row('3.1(a)', 'Outward taxable supplies (other than zero/nil/exempt)', (float) $out['total_taxable'] - $nil,
                (float) $out['total_igst'], (float) $out['total_cgst'], (float) $out['total_sgst'], (float) $out['total_cess']),
            $row('3.1(c)', 'Other outward supplies (Nil rated, exempted)', $nil, 0, 0, 0, 0),
            $row('3.1(d)', 'Inward supplies liable to reverse charge (RCM)', (float) ($itc['rcm_taxable'] ?? 0), 0, 0, 0, 0,
                (float) ($itc['rcm_tax'] ?? 0)),
            $row('4(A)(5)', 'Eligible ITC - All other inward supplies (Purchases + bill charges)', (float) $itc['total_taxable'],
                (float) $itc['total_igst'], (float) $itc['total_cgst'], (float) $itc['total_sgst'], (float) $itc['total_cess']),
            $row('4(D)', 'Ineligible / Blocked ITC (Section 17(5) / others)', 0, 0, 0, 0, 0, (float) ($itc['ineligible_itc'] ?? 0)),
            $row('Net Payable', 'Net GST Payable in Cash (Output Liability - Eligible ITC)', 0,
                (float) $net['igst'], (float) $net['cgst'], (float) $net['sgst'], (float) $net['cess'], (float) $net['total']),
        ];
    }
}
