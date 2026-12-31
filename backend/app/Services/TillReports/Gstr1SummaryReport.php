<?php

namespace App\Services\TillReports;

use App\Models\Invoice;
use App\Models\Store;

/**
 * GSTR-1 working rows: one row per document and GST rate, placed in its table
 * (till row: Gstr1TableRow). Own-rate charges join the rate they are taxed at.
 *
 * B2C Large is an inter-state bill to an unregistered buyer above the
 * threshold in `gst.b2cl_threshold` (₹1,00,000 since 1 Aug 2024; the till's
 * local version still used ₹2,50,000). A bill with no item rows reports one
 * row at the rate its header implies, not an assumed 12%.
 */
class Gstr1SummaryReport extends ArrayTillReport
{
    public function key(): string { return 'gstr1-summary'; }

    public function rules(): array { return ['section' => 'nullable|in:all,b2b,b2c_large,b2c_small,notes']; }

    public function defaultSort(): array { return ['document_date', 'asc']; }

    protected function sortKeys(): array
    {
        return ['document_date', 'document_number', 'section_table', 'rate', 'taxable_value', 'total_invoice_value'];
    }

    protected function searchColumns(): array { return ['document_number', 'recipient_gstin', 'recipient_name']; }

    protected function sums(): array { return ['taxable_value', 'cgst', 'sgst', 'igst']; }

    protected function rows(int $storeId, array $window, array $filters): array
    {
        $storeState = substr((string) (Store::find($storeId)?->state_code ?? ''), 0, 2);
        $threshold = (float) config('gst.b2cl_threshold', 100000);
        $wanted = $filters['section'] ?? 'all';

        $invoices = Invoice::with(['items', 'charges'])
            ->where('store_id', $storeId)
            ->whereIn('module_key', array_merge(['invoice'], ReportSql::RETURN_KEYS))
            ->where(fn ($q) => $q->where('status', '!=', 'cancelled')->orWhereNull('status'))
            ->whereDate('invoice_date', '>=', $window['from'])
            ->whereDate('invoice_date', '<=', $window['to'])
            ->orderBy('invoice_date')->orderBy('id')
            ->get();

        $rows = [];
        foreach ($invoices as $inv) {
            $isNote = in_array($inv->module_key, ReportSql::RETURN_KEYS, true);
            $gstin = trim((string) $inv->customer_gstin);
            $pos = substr((string) ($inv->place_of_supply ?: $storeState), 0, 2);
            $interState = $storeState !== '' && $pos !== '' && $pos !== $storeState;

            [$key, $section] = match (true) {
                $isNote => ['notes', 'Table 9: Credit/Debit Notes'],
                strlen($gstin) === 15 => ['b2b', 'Table 4: B2B Invoices'],
                $interState && (float) $inv->grand_total > $threshold => ['b2c_large', 'Table 5: B2C Large'],
                default => ['b2c_small', 'Table 7: B2C Small'],
            };

            if ($wanted !== 'all' && $wanted !== $key) {
                continue;
            }

            // A credit note takes tax back, so its row subtracts from the totals.
            $signed = fn (float $value) => round($isNote ? -abs($value) : $value, 2);

            foreach ($this->byRate($inv) as $rate => $v) {
                $rows[] = [
                    'section_table' => $section,
                    'document_number' => (string) $inv->invoice_number,
                    'document_date' => $inv->invoice_date->toDateString(),
                    'recipient_gstin' => $gstin !== '' ? $gstin : '-',
                    'recipient_name' => (string) ($inv->customer_name ?: 'Counter Customer'),
                    'place_of_supply' => (string) ($inv->place_of_supply ?: $storeState),
                    'rate' => (float) $rate,
                    'taxable_value' => $signed($v['taxable']),
                    'cgst' => $signed($v['cgst']),
                    'sgst' => $signed($v['sgst']),
                    'igst' => $signed($v['igst']),
                    'total_invoice_value' => $signed((float) $inv->grand_total),
                ];
            }
        }

        return $rows;
    }

    /** @return array<int|string, array{taxable:float,cgst:float,sgst:float,igst:float}> */
    private function byRate(Invoice $inv): array
    {
        $out = [];
        $add = function ($rate, float $taxable, float $cgst, float $sgst, float $igst) use (&$out) {
            $key = (string) (round((float) $rate * 4) / 4);
            $out[$key] ??= ['taxable' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0, 'igst' => 0.0];
            $out[$key]['taxable'] += $taxable;
            $out[$key]['cgst'] += $cgst;
            $out[$key]['sgst'] += $sgst;
            $out[$key]['igst'] += $igst;
        };

        if ($inv->items->isNotEmpty()) {
            foreach ($inv->items as $it) {
                $cgst = (float) $it->cgst_amount;
                $sgst = (float) $it->sgst_amount;
                $igst = (float) $it->igst_amount;
                $taxable = $it->taxable_amount !== null ? (float) $it->taxable_amount : (float) $it->total_amount - $cgst - $sgst - $igst;
                $add($it->gst_percent, $taxable, $cgst, $sgst, $igst);
            }
        } else {
            $taxable = (float) ($inv->taxable_subtotal ?? $inv->subtotal ?? 0);
            $tax = (float) $inv->tax_total;
            $rate = $taxable > 0 ? round($tax * 100 / $taxable * 4) / 4 : 0;
            $add($rate, $taxable, (float) ($inv->cgst_total ?? 0), (float) ($inv->sgst_total ?? 0), (float) ($inv->igst_total ?? 0));
        }

        foreach ($inv->charges as $charge) {
            if ($charge->include_in_assessable || abs((float) $charge->total_amount) < 0.005) {
                continue;
            }
            $add($charge->gst_percent, (float) $charge->taxable_amount, (float) $charge->cgst_amount,
                (float) $charge->sgst_amount, (float) $charge->igst_amount);
        }

        ksort($out, SORT_NUMERIC);

        return $out;
    }
}
