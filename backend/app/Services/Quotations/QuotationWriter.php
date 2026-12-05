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

    /**
     * Lines and totals for a quotation. Quantities are pack quantities; the
     * loose and batch fields ride along so the till can rebuild its cart.
     */
    public function computeTotals(array $items, ?Store $store, ?string $placeOfSupply): array
    {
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

        foreach ($items as $raw) {
            $qty = (float) $raw['qty'];
            $price = (float) $raw['unit_price'];
            $discPercent = (float) ($raw['discount_percent'] ?? 0);
            $gross = round($qty * $price, 2);
            $discount = isset($raw['discount_amount'])
                ? round((float) $raw['discount_amount'], 2)
                : round($gross * $discPercent / 100, 2);
            $taxable = round(max(0, $gross - $discount), 2);
            $gst = (float) ($raw['gst_percent'] ?? 0);
            $tax = round($taxable * $gst / 100, 2);

            $cgst = $interState ? 0.0 : round($tax / 2, 2);
            $sgst = $interState ? 0.0 : round($tax - $cgst, 2);
            $igst = $interState ? $tax : 0.0;

            $subtotal += $taxable;
            $discountTotal += $discount;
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
        $totals = $this->computeTotals($validated['items'], $store, $validated['place_of_supply'] ?? null);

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
