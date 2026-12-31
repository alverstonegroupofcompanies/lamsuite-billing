<?php

namespace App\Services\Quotations;

use App\Models\AuditLog;
use App\Models\Invoice;
use App\Models\InvoiceItem;
use App\Models\Store;
use App\Services\DocumentNumbering\NumberAllocator;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * DOC-003 / T2.5 — one writer for both the admin screen and the counter door.
 * A draft carries a temporary marker and no book number; issuing it draws the
 * quotation series at that moment, and an issued number never changes.
 */
class QuotationWriter
{
    public function __construct(private NumberAllocator $allocator) {}

    public function isUnnumbered(Invoice $quotation): bool
    {
        $number = trim((string) $quotation->invoice_number);

        return $number === '' || str_starts_with($number, 'DRAFT-');
    }

    private function packs(array $raw, ?string $taxMode): float
    {
        $qty = (float) $raw['qty'];

        return $taxMode === null
            ? $qty
            : $qty + (float) ($raw['loose_qty'] ?? 0) / max(1, (int) ($raw['units_per_pack'] ?? 1));
    }

    /** A percentage with no amount beside it is still a discount. */
    private function lineDiscount(array $raw, float $gross): float
    {
        $percent = (float) ($raw['discount_percent'] ?? 0);
        $amount = (float) ($raw['discount_amount'] ?? 0);

        return $amount > 0 || $percent <= 0 ? round($amount, 2) : round($gross * $percent / 100, 2);
    }

    /**
     * Whether a saved quotation's rates already held the GST, read from its own totals:
     * the document does not record the mode it was saved in.
     */
    public function storedTaxMode(Invoice $quotation): string
    {
        $net = 0.0;
        foreach ($quotation->items as $item) {
            $net += $this->packs($item->toArray(), 'inclusive') * (float) $item->unit_price;
        }
        $net -= (float) $quotation->discount_total;
        $tax = (float) $quotation->tax_total;
        $total = (float) $quotation->subtotal + $tax;

        return $tax > 0 && abs($total - $net) < abs($total - ($net + $tax)) ? 'inclusive' : 'exclusive';
    }

    /** The part of a saved quotation's discount that was given on the whole bill. */
    public function storedBillDiscount(Invoice $quotation): float
    {
        $onLines = (float) $quotation->items->sum('discount_amount');

        return round(max(0, (float) $quotation->discount_total - $onLines), 2);
    }

    /**
     * Lines and totals for a quotation. Quantities are pack quantities; the
     * loose and batch fields ride along so the till can rebuild its cart.
     */
    public function computeTotals(array $items, ?Store $store, ?string $placeOfSupply, ?string $taxMode = null, float $billDiscount = 0.0): array
    {
        // The till names its tax mode; an inclusive rate already contains the GST, and loose
        // units are priced as their share of a pack. Callers that name none are unchanged.
        // A place of supply arrives as a label ("29-Karnataka") from the till and as a bare
        // code from older screens, so the split compares the two states, not the strings.
        $storeState = \App\Support\Gst\StateCodes::code($store?->state_code) ?: '32';
        $posCode = \App\Support\Gst\StateCodes::code($placeOfSupply) ?: $storeState;
        $interState = $posCode !== $storeState;

        $lines = [];
        $subtotal = 0.0;
        $discountTotal = 0.0;
        $taxTotal = 0.0;
        $cgstTotal = 0.0;
        $sgstTotal = 0.0;
        $igstTotal = 0.0;

        // Each line's value after its own discount, so a discount on the whole bill can be
        // shared over the lines in proportion before the tax is worked out.
        $nets = [];
        foreach ($items as $i => $raw) {
            $gross = round($this->packs($raw, $taxMode) * (float) $raw['unit_price'], 2);
            $nets[$i] = round(max(0, $gross - $this->lineDiscount($raw, $gross)), 2);
        }
        $netTotal = round(array_sum($nets), 2);
        $billDiscount = round(min(max(0, $billDiscount), $netTotal), 2);
        $unshared = $billDiscount;
        $lastPriced = array_key_last(array_filter($nets));

        foreach ($items as $i => $raw) {
            $qty = (float) $raw['qty'];
            $price = (float) $raw['unit_price'];
            $discPercent = (float) ($raw['discount_percent'] ?? 0);
            $gross = round($this->packs($raw, $taxMode) * $price, 2);
            $discount = $this->lineDiscount($raw, $gross);
            $share = 0.0;
            if ($billDiscount > 0 && $nets[$i] > 0) {
                $share = $i === $lastPriced ? $unshared : round($billDiscount * $nets[$i] / $netTotal, 2);
                $unshared = round($unshared - $share, 2);
            }
            $taxable = round(max(0, $nets[$i] - $share), 2);
            $gst = (float) ($raw['gst_percent'] ?? 0);
            if ($taxMode === 'inclusive') {
                $net = $taxable;
                $taxable = round($net * 100 / (100 + $gst), 2);
                $tax = round($net - $taxable, 2);
            } else {
                $tax = round($taxable * $gst / 100, 2);
            }

            $cgst = $interState ? 0.0 : round($tax / 2, 2);
            $sgst = $interState ? 0.0 : round($tax - $cgst, 2);
            $igst = $interState ? $tax : 0.0;

            $subtotal += $taxable;
            $discountTotal += $discount + $share;
            $taxTotal += $tax;
            $cgstTotal += $cgst;
            $sgstTotal += $sgst;
            $igstTotal += $igst;

            $lines[] = [
                'product_id' => is_numeric($raw['product_id'] ?? null) ? (int) $raw['product_id'] : null,
                'product_name' => $raw['product_name'],
                'batch_no' => $raw['batch_no'] ?? null,
                'expiry_date' => $raw['expiry_date'] ?? null,
                'qty' => $qty,
                'loose_qty' => (float) ($raw['loose_qty'] ?? 0),
                'units_per_pack' => (int) ($raw['units_per_pack'] ?? 1),
                'unit_price' => $price,
                'discount_percent' => $discPercent,
                'discount_amount' => $discount,
                'taxable_amount' => $taxable,
                'gst_percent' => $gst,
                'cgst_amount' => $cgst,
                'sgst_amount' => $sgst,
                'igst_amount' => $igst,
                'cess_amount' => 0,
                'tax_amount' => $tax,
                'total_amount' => round($taxable + $tax, 2),
            ];
        }

        return [
            'lines' => $lines,
            'subtotal' => round($subtotal, 2),
            'discount_total' => round($discountTotal, 2),
            'tax_total' => round($taxTotal, 2),
            'cgst_total' => round($cgstTotal, 2),
            'sgst_total' => round($sgstTotal, 2),
            'igst_total' => round($igstTotal, 2),
            'grand_total' => round($subtotal + $taxTotal, 2),
        ];
    }

    /**
     * Create or update a quotation. `$extra` carries door-owned columns the
     * caller must not spoof (store is resolved by the caller, external id and
     * counter come from the request).
     */
    public function save(
        array $validated,
        int $storeId,
        ?Store $store,
        ?Invoice $quotation = null,
        ?int $userId = null,
        array $extra = []
    ): Invoice {
        $totals = $this->computeTotals(
            $validated['items'],
            $store,
            $validated['place_of_supply'] ?? null,
            $validated['tax_mode'] ?? null,
            (float) ($validated['bill_discount_amount'] ?? 0)
        );

        $customerId = $validated['customer_id'] ?? $quotation?->customer_id;
        $customerName = $validated['customer_name']
            ?? ($customerId ? \App\Models\Party::whereKey($customerId)->value('name') : null)
            ?? 'Walk-in Customer';

        $data = array_merge($extra, [
            'store_id' => $storeId,
            'module_key' => 'quotation',
            'invoice_date' => $validated['invoice_date'],
            'due_date' => $validated['valid_until'] ?? null,
            'customer_id' => $customerId,
            'customer_name' => $customerName,
            'customer_phone' => $validated['customer_phone'] ?? null,
            'customer_gstin' => $validated['customer_gstin'] ?? null,
            'place_of_supply' => $validated['place_of_supply'] ?? null,
            'subtotal' => $totals['subtotal'],
            'taxable_subtotal' => $totals['subtotal'],
            'discount_total' => $totals['discount_total'],
            'tax_total' => $totals['tax_total'],
            'cgst_total' => $totals['cgst_total'],
            'sgst_total' => $totals['sgst_total'],
            'igst_total' => $totals['igst_total'],
            'cess_total' => 0,
            'round_off' => 0,
            'grand_total' => $totals['grand_total'],
            'paid_amount' => 0,
            'payment_mode' => 'Quotation',
            'status' => $validated['status'] ?? ($quotation?->status ?? 'issued'),
        ]);

        return DB::transaction(function () use ($data, $validated, $quotation, $storeId, $userId, $totals) {
            if ($quotation) {
                $data['version'] = (int) $quotation->version + 1;

                // DOC-003: a draft carries a temporary marker and no book number;
                // issuing it draws the quotation series number at that moment.
                if (($data['status'] ?? null) === 'issued' && $this->isUnnumbered($quotation)) {
                    $allocation = $this->allocator->reserve(
                        $storeId,
                        'quotation',
                        Carbon::parse($validated['invoice_date'])->toDateString(),
                        ['document_table' => 'invoices']
                    );
                    $data['invoice_number'] = $allocation->number;
                }

                $quotation->update($data);
                InvoiceItem::where('invoice_id', $quotation->id)->delete();
                $target = $quotation;
                $action = 'update_quotation';
                if (isset($allocation)) {
                    $this->allocator->attach($allocation, 'invoices', (int) $quotation->id);
                }
            } else {
                $status = $data['status'] ?? 'issued';
                if ($status === 'issued') {
                    $allocation = $this->allocator->reserve(
                        $storeId,
                        'quotation',
                        Carbon::parse($validated['invoice_date'])->toDateString(),
                        ['document_table' => 'invoices']
                    );
                    $data['invoice_number'] = $allocation->number;
                } else {
                    $data['invoice_number'] = 'DRAFT-' . strtoupper(Str::random(10));
                }

                $target = Invoice::create($data);
                $action = 'create_quotation';

                if (isset($allocation)) {
                    $this->allocator->attach($allocation, 'invoices', (int) $target->id);
                }
            }

            foreach ($totals['lines'] as $line) {
                InvoiceItem::create(array_merge($line, ['invoice_id' => $target->id]));
            }

            AuditLog::log(
                $action,
                'Invoice',
                (string) $target->id,
                null,
                ['invoice_number' => $target->invoice_number, 'grand_total' => $target->grand_total, 'items' => count($totals['lines'])],
                $storeId,
                $userId
            );

            return $target;
        });
    }
}
