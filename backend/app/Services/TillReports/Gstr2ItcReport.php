<?php

namespace App\Services\TillReports;

use App\Models\Purchase;
use App\Services\Reports\PurchaseRegisterService;

/**
 * Input tax credit per supplier document (till row: Gstr2ItcRow). A charge on
 * the supplier's bill is claimable, refused or reverse-charge by its own head;
 * a separately paid charge is shown beside the bill, never inside it.
 */
class Gstr2ItcReport extends ArrayTillReport
{
    public function key(): string { return 'gstr-2-itc'; }

    public function rules(): array { return ['itc_eligibility' => 'nullable|in:all,eligible,ineligible,blocked']; }

    public function defaultSort(): array { return ['invoice_date', 'desc']; }

    protected function sortKeys(): array { return ['invoice_date', 'supplier_name', 'invoice_number', 'taxable_value', 'total_tax', 'total_invoice_value']; }

    protected function searchColumns(): array { return ['supplier_gstin', 'supplier_name', 'invoice_number']; }

    protected function sums(): array
    {
        return ['taxable_value', 'cgst_amount', 'sgst_amount', 'igst_amount', 'total_tax', 'total_invoice_value',
            'charge_claimable_tax', 'charge_refused_tax', 'charge_rcm_tax'];
    }

    protected function rows(int $storeId, array $window, array $filters): array
    {
        $register = app(PurchaseRegisterService::class);
        $wanted = $filters['itc_eligibility'] ?? 'all';

        $purchases = Purchase::with(['items', 'charges'])
            ->where('store_id', $storeId)
            ->where(fn ($q) => $q->where('status', '!=', 'cancelled')->orWhereNull('status'))
            ->where(fn ($q) => $q->whereNotIn('module_key', ReportSql::PURCHASE_ORDER_KEYS)->orWhereNull('module_key'))
            ->whereDate('invoice_date', '>=', $window['from'])
            ->whereDate('invoice_date', '<=', $window['to'])
            ->get();

        $rows = [];
        foreach ($purchases as $p) {
            $eligibility = (string) ($p->itc_eligibility ?: 'eligible');
            if ($wanted !== 'all' && $eligibility !== $wanted) {
                continue;
            }

            $isNote = in_array($p->module_key, ReportSql::PURCHASE_RETURN_KEYS, true);
            $sign = $isNote ? -1 : 1;
            $s = $register->summary($p);
            $billed = array_filter($s['by_head'], fn ($h) => $h['in_payable']);
            $sum = fn (array $heads, string $k) => round(array_sum(array_column($heads, $k)), 2);

            $rows[] = [
                'supplier_gstin' => (string) ($p->supplier_gstin ?: '-'),
                'supplier_name' => (string) $p->supplier_name,
                'invoice_number' => (string) ($p->supplier_invoice_no ?: $p->invoice_number),
                'invoice_date' => $p->invoice_date->toDateString(),
                'invoice_type' => $isNote ? 'Debit Note' : ($p->is_rcm ? 'RCM' : 'Regular'),
                'taxable_value' => $sign * round((float) $p->subtotal, 2),
                'cgst_amount' => $sign * round((float) $p->cgst_total, 2),
                'sgst_amount' => $sign * round((float) $p->sgst_total, 2),
                'igst_amount' => $sign * round((float) $p->igst_total, 2),
                'total_tax' => $sign * round((float) $p->tax_total, 2),
                'total_invoice_value' => $sign * round((float) $p->grand_total, 2),
                'itc_eligibility' => $eligibility,
                'rcm_applicable' => (bool) $p->is_rcm,
                'charge_taxable' => $sign * $sum($billed, 'taxable'),
                'charge_tax' => $sign * $sum($billed, 'tax'),
                'charge_claimable_tax' => $sign * $sum(array_filter($billed, fn ($h) => $h['itc_eligibility'] === 'eligible' && !$h['is_rcm']), 'tax'),
                'charge_refused_tax' => $sign * $sum(array_filter($billed, fn ($h) => $h['itc_eligibility'] !== 'eligible' && !$h['is_rcm']), 'tax'),
                'charge_rcm_tax' => $sign * $sum(array_filter($billed, fn ($h) => $h['is_rcm']), 'tax'),
                'separately_paid_taxable' => $sign * (float) $s['separately_paid']['taxable'],
                'separately_paid_tax' => $sign * (float) $s['separately_paid']['tax'],
                'charge_heads' => implode('; ', array_map(fn ($h) => sprintf('%s %.2f@%s%% %s%s', $h['head_code'], $h['taxable'],
                    rtrim(rtrim(number_format((float) $h['gst_percent'], 2, '.', ''), '0'), '.'),
                    $h['in_payable'] ? 'in bill' : 'paid separately', $h['is_rcm'] ? ' RCM' : ''), $s['by_head'])),
            ];
        }

        return $rows;
    }
}
