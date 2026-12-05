<?php

namespace App\Services\Sales;

use App\Models\Invoice;
use App\Models\InvoiceCharge;

/**
 * EXP-02 on the way back: the income ledgers billed on a sale come back with its credit
 * note, pro-rata to the value this note returns, and never below what earlier notes
 * already gave back. Rows are stored negative, so every report that reads charge rows
 * subtracts them without a special case.
 */
class SalesChargeReversalService
{
    /**
     * @return array{0: array<int, array<string, mixed>>, 1: array<int, array<string, mixed>>}  [resolved, calculated]
     */
    public function calculate(int $storeId, Invoice $original, ?Invoice $current, float $returnedTaxable): array
    {
        $original->loadMissing('charges');

        $charges = $original->charges
            ->filter(fn ($charge) => !(bool) $charge->include_in_assessable && abs((float) $charge->total_amount) >= 0.005)
            ->values();
        if ($charges->isEmpty()) {
            return [[], []];
        }

        $originalTaxable = (float) $original->taxable_subtotal;
        if ($originalTaxable <= 0) {
            $originalTaxable = (float) $original->items()->sum('taxable_amount');
        }
        $returned = $returnedTaxable;
        if ($originalTaxable <= 0 || $returned <= 0) {
            return [[], []];
        }

        $share = min(1.0, $returned / $originalTaxable);

        // What prior notes already credited for this bill, per ledger.
        $prior = InvoiceCharge::where('store_id', $storeId)
            ->where('source', 'return_reversal')
            ->where('note', 'orig:' . $original->id)
            ->when($current, fn ($q) => $q->where('invoice_id', '!=', $current->id))
            ->get()
            ->groupBy('head_code')
            ->map(fn ($rows) => (float) $rows->sum('amount'));

        $resolved = [];
        $calculated = [];

        foreach ($charges as $charge) {
            $already = (float) ($prior[$charge->head_code] ?? 0);
            $remaining = (float) $charge->amount + $already;
            if ($remaining <= 0.005) {
                continue;
            }

            $amount = round(-1 * min($remaining, (float) $charge->amount * $share), 2);
            if (abs($amount) < 0.005) {
                continue;
            }

            $factor = $amount / (float) $charge->amount;
            $cgst = round((float) $charge->cgst_amount * $factor, 2);
            $sgst = round((float) $charge->sgst_amount * $factor, 2);
            $igst = round((float) $charge->igst_amount * $factor, 2);
            $cess = round((float) $charge->cess_amount * $factor, 2);
            $taxable = round((float) $charge->taxable_amount * $factor, 2);

            $resolved[] = [
                'charge_id' => 'REV' . (count($resolved) + 1),
                'external_id' => null,
                'seq' => count($resolved) + 1,
                'head_code' => $charge->head_code,
                'head_name' => $charge->head_name,
                'note' => 'orig:' . $original->id,
                'sac_code' => $charge->sac_code,
                'amount' => $amount,
                'gst_percent' => (float) $charge->gst_percent,
                'cess_percent' => 0,
                'treatment' => 'add_to_cost',
                'spread_method' => 'value',
                'include_in_assessable' => false,
                'place_of_supply' => $original->place_of_supply,
                'source' => 'return_reversal',
            ];

            $calculated[] = [
                'allocations' => [],
                'spread_method' => 'value',
                'spread_basis_used' => 'value',
                'include_in_assessable' => false,
                'sac_code' => $charge->sac_code,
                'amount' => $amount,
                'gst_rate' => (float) $charge->gst_percent,
                'taxable_amount' => $taxable,
                'cgst_amount' => $cgst,
                'sgst_amount' => $sgst,
                'igst_amount' => $igst,
                'cess_amount' => $cess,
                'total_amount' => round($taxable + $cgst + $sgst + $igst + $cess, 2),
            ];
        }

        return [$resolved, $calculated];
    }
}
