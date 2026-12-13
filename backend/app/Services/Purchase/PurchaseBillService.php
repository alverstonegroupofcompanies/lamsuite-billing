<?php

namespace App\Services\Purchase;

use App\Models\AuditLog;
use App\Models\Counter;
use App\Models\InterStoreDocument;
use App\Models\Purchase;
use App\Models\PurchaseItem;
use App\Models\Store;
use App\Services\DocumentNumbering\NumberAllocator;
use App\Services\Sales\PharmacistGate;
use App\Support\RestrictedDrugResolver;
use Illuminate\Validation\ValidationException;
use App\Services\Tax\TaxEngine;
use App\Services\Trading\InterStoreDocumentService;
use Illuminate\Support\Facades\DB;

/**
 * IST-011: the one place an inward purchase bill is filed. POST /api/purchases,
 * an inter-store conversion and the admin's post action all land here, so the
 * shelf, the ledger, the supplier balance and the tax numbers are produced by
 * exactly one path (SYNC-007). Extracted behaviour-preserving from
 * PurchaseController::store.
 */
class PurchaseBillService
{
    public function __construct(
        private readonly PurchaseChargeService $chargeService,
        private readonly PurchasePostingService $posting,
    ) {
    }

    /**
     * @param array<string, mixed> $validated  the validated purchase payload
     * @param array<int, ?int>     $productIds resolved buyer-store product ids, line order
     */
    public function file(
        int $storeId,
        array $validated,
        ?int $supplierId,
        array $productIds,
        ?string $externalId,
        ?Counter $counter,
        ?int $userId,
        ?InterStoreDocument $interStoreDocument = null,
        ?string $mismatchReason = null
    ): Purchase {
        $store = Store::find($storeId);
        $storeStateCode = $store ? ($store->state_code ?: '32') : '32';
        $chargeService = $this->chargeService;
        $posting = $this->posting;

        $pharmacist = null;
        $restrictedLines = [];

        return DB::transaction(function () use (&$pharmacist, &$restrictedLines, $validated, $supplierId, $productIds, $externalId, $storeId, $storeStateCode, $chargeService, $posting, $counter, $userId, $interStoreDocument, $mismatchReason) {
            $engineLines = $chargeService->engineLines($validated['lines']);

            $freightCharges = round((float)($validated['freight_charges'] ?? 0), 2);

            // A charge is only as good as the head it belongs to, and a head belongs to exactly
            // one store (R12) — so this is checked before a single row of the bill is written.
            $documentPos = $validated['place_of_supply'] ?? null;
            $engineCharges = !empty($validated['charges'])
                ? $chargeService->resolveForStore((int)$storeId, $validated['charges'], $documentPos)
                // Legacy freight is a 0%-GST add-to-cost charge, so the engine — not this
                // controller — decides round-off and the per-line landed cost (PUR-017).
                : $chargeService->legacyFreight((int)$storeId, $freightCharges, $documentPos);

            $manualRoundOff = isset($validated['round_off'])
                ? round((float)$validated['round_off'], 2)
                : null;

            $calcResult = TaxEngine::calculateDocumentTaxes([
                'store_state' => $storeStateCode,
                'customer_gstin' => $validated['supplier_gstin'] ?? null,
                // 'XX' was never a state code. An inter-state bill is decided by the supplier
                // GSTIN first, then by the 2-digit place of supply sent with the bill.
                'place_of_supply' => $validated['place_of_supply'] ?? null,
                'default_tax_mode' => 'exclusive',
                'lines' => $engineLines,
                'bill_discount' => [
                    'type' => $validated['bill_discount_type'] ?? 'amount',
                    'value' => (float)($validated['bill_discount'] ?? 0),
                ],
                'charges' => $engineCharges,
                'separately_paid_in_payable' => $chargeService->separatelyPaidInPayable((int)$storeId),
                'auto_round_off' => $manualRoundOff === null,
                'manual_round_off' => $manualRoundOff,
            ]);

            $chargeService->assertStaysPayable($calcResult);

            $netBeforeRound = (float)$calcResult['net_before_round'];
            $roundOff = (float)$calcResult['round_off'];
            $grandTotal = (float)$calcResult['grand_total'];

            // IST-010: a conversion whose total differs from the seller's invoice
            // beyond the pair's tolerance needs a recorded reason — before any row
            // of the bill is written, so a refused conversion leaves nothing behind.
            if ($interStoreDocument) {
                app(InterStoreDocumentService::class)->assertPostable(
                    $interStoreDocument,
                    $storeId,
                    $grandTotal,
                    $mismatchReason
                );

                // IST-022: a converted batch carries the seller's expiry; the posting
                // path would otherwise invent one a year out. The buyer must say so.
                foreach ($validated['lines'] as $i => $l) {
                    if (trim((string) ($l['batch_no'] ?? '')) !== '' && trim((string) ($l['expiry_date'] ?? '')) === '') {
                        throw ValidationException::withMessages([
                            "lines.$i.expiry_date" => ['Enter the expiry date for batch ' . $l['batch_no'] . ' — the seller did not send one.'],
                        ]);
                    }
                }

                // IST-019: a scheduled drug is received over the same pharmacist
                // registration that governs selling it.
                $restrictedLines = RestrictedDrugResolver::forLines($storeId, array_map(
                    fn ($l, $i) => [
                        'product_id' => $productIds[$i] ?? null,
                        'product_name' => $l['product_name'] ?? '',
                        'batch_no' => $l['batch_no'] ?? null,
                        'qty' => (float) ($l['pack_qty'] ?? $l['qty'] ?? 0),
                    ],
                    $validated['lines'],
                    array_keys($validated['lines'])
                ));
                $pharmacist = PharmacistGate::require(
                    $storeId,
                    $counter?->id,
                    $restrictedLines,
                    $validated['pharmacist_id'] ?? null,
                    $validated['pharmacist_pin'] ?? null,
                    'purchase'
                );
            }

            // One supplier cannot file the same bill number twice. Checked before any row is
            // written, so a duplicate leaves the store untouched (PUR-06).
            $posting->assertUniqueBill(
                (int) $storeId,
                'purchase',
                isset($validated['supplier_id']) ? $supplierId : null,
                $validated['supplier_name'],
                $validated['invoice_number'],
            );

            // DOC-001: the inward bill's own number comes from the store series,
            // dated when the server files it. The supplier's bill number stays in
            // `supplier_invoice_no` and never names our series.
            $allocation = app(NumberAllocator::class)->reserve(
                (int) $storeId,
                'purchase_bill',
                now()->toDateString(),
                ['document_table' => 'purchases']
            );

            $purchase = Purchase::create([
                'store_id' => $storeId,
                'external_id' => $externalId,
                'supplier_id' => $supplierId,
                'supplier_name' => $validated['supplier_name'],
                'supplier_gstin' => $validated['supplier_gstin'] ?? null,
                'document_number' => $allocation->number,
                'invoice_number' => $validated['invoice_number'],
                'supplier_invoice_no' => $validated['invoice_number'],
                'counter_id' => $counter?->id,
                'counter_code' => $counter?->counter_code,
                'invoice_date' => $validated['invoice_date'],
                'subtotal' => $calcResult['gross_subtotal'],
                'tax_total' => $calcResult['total_tax'],
                'cgst_total' => $calcResult['cgst_total'],
                'sgst_total' => $calcResult['sgst_total'],
                'igst_total' => $calcResult['igst_total'],
                'cess_total' => $calcResult['cess_total'],
                'is_interstate' => $calcResult['is_inter_state'],
                'is_rcm' => (bool)($validated['is_rcm'] ?? false),
                'itc_eligibility' => $validated['itc_eligibility'] ?? 'eligible',
                'freight_charges' => $freightCharges,
                'bill_discount_type' => $validated['bill_discount_type'] ?? 'amount',
                // Persist the operator-entered value (percent or amount) so edit screens can round-trip it.
                'bill_discount' => (float)($validated['bill_discount'] ?? 0),
                // PUR-009: remember whose state decided intra vs inter for this bill's charges.
                'place_of_supply' => $calcResult['place_of_supply'],
                'round_off' => $roundOff,
                'grand_total' => $grandTotal,
                'paid_amount' => 0,
                'status' => 'received',
                'expected_delivery_date' => $validated['due_date'] ?? null,
                'notes' => $validated['notes'] ?? null,
            ]);

            app(NumberAllocator::class)->attach($allocation, 'purchases', (int) $purchase->id);

            $itemIdsByLine = [];
            $createdItems = [];
            foreach ($calcResult['lines'] as $idx => $cLine) {
                $rawLine = $validated['lines'][$idx];
                $item = PurchaseItem::create([
                    'purchase_id' => $purchase->id,
                    'product_id' => $productIds[$idx] ?? null,
                    'product_name' => $rawLine['product_name'],
                    'batch_no' => $rawLine['batch_no'] ?? null,
                    'expiry_date' => $rawLine['expiry_date'] ?? null,
                    'mfg_date' => $rawLine['mfg_date'] ?? null,
                    'hsn_code' => $rawLine['hsn_code'] ?? null,
                    'selling_rate' => $rawLine['selling_rate'] ?? null,
                    'pack_qty' => $cLine['qty'],
                    'loose_qty' => $cLine['loose_qty'],
                    'gross_weight_kg' => $rawLine['gross_weight_kg'] ?? null,
                    'free_qty' => $cLine['free_qty'],
                    'free_loose_qty' => $rawLine['free_loose_qty'] ?? 0,
                    'units_per_pack' => $cLine['units_per_pack'],
                    'unit_name' => $rawLine['unit_name'] ?? null,
                    'sub_unit_name' => $rawLine['sub_unit_name'] ?? null,
                    // qty is billed PACKS everywhere else in the book; storing units here made the
                    // server stock five times the shelf for a five-a-pack line (PUR-05).
                    'qty' => $cLine['qty'],
                    'purchase_rate' => $cLine['unit_price'],
                    'ptr' => $rawLine['ptr'] ?? $cLine['unit_price'],
                    'pts' => $rawLine['pts'] ?? null,
                    'ptss' => $rawLine['ptss'] ?? null,
                    'discount_type' => $rawLine['discount_type'] ?? 'percent',
                    'discount_percent' => ($rawLine['discount_type'] ?? 'percent') === 'percent' ? ($rawLine['discount_percent'] ?? 0) : 0,
                    'discount_amount' => $cLine['line_discount'],
                    'effective_unit_cost' => $cLine['effective_unit_cost'] ?? 0,
                    'taxable_amount' => $cLine['taxable_amount'],
                    'mrp' => $rawLine['mrp'] ?? 0,
                    'gst_percent' => $cLine['gst_rate'],
                    'cgst_amount' => $cLine['cgst_amount'],
                    'sgst_amount' => $cLine['sgst_amount'],
                    'igst_amount' => $cLine['igst_amount'],
                    'cess_amount' => $cLine['cess_amount'],
                    'tax_amount' => $cLine['total_tax'],
                    'total_amount' => $cLine['total_amount'],
                ]);

                $item->batchMeta = [
                    'scheme_rule' => $rawLine['scheme_rule'] ?? null,
                    'mrp_includes_tax' => $rawLine['mrp_includes_tax'] ?? null,
                    'manufacturer_id' => $rawLine['manufacturer_id'] ?? null,
                    'manufacturer_name' => $rawLine['manufacturer_name'] ?? null,
                    'rack_location' => $rawLine['rack_location'] ?? null,
                    'shelf_location' => $rawLine['shelf_location'] ?? null,
                    'batch_barcode' => $rawLine['batch_barcode'] ?? null,
                    'batch_status' => $rawLine['batch_status'] ?? 'active',
                ];
                $itemIdsByLine[(string) ($cLine['line_id'] ?? $idx)] = $item->id;
                $createdItems[] = $item;
            }

            // A bill entered on the server is the same debt as one pushed by a till: the shelf,
            // the stock ledger and the supplier's balance all move through the one posting path.
            // Stock comes first so the batch exists when the charge spread writes landed cost.
            $posting->postInward(
                $purchase,
                [],
                $createdItems,
                0.0,
                null,
                $counter,
                $userId
            );

            // Money that is not goods still has to be stored: charge rows, their paisa-exact
            // spread across these item lines, the landed cost, and any expense register entry.
            $chargeService->post($purchase, $engineCharges, $engineLines, $calcResult, $itemIdsByLine, $userId);

            // The bill's identity in the book, for the unique index and the supplier ledger.
            $posting->stampBillKey($purchase);

            AuditLog::log(
                'purchase_posted',
                'Purchase',
                (string) $purchase->id,
                null,
                [
                    'status' => $purchase->status,
                    'grand_total' => (float) $purchase->grand_total,
                    'document_number' => $purchase->document_number,
                    'supplier_invoice_no' => $purchase->supplier_invoice_no,
                    'counter_code' => $purchase->counter_code,
                ],
                (int) $storeId,
                $userId
            );

            // IST-011/013: the conversion is stamped inside the same transaction,
            // so a purchase and its "posted" status commit together or not at all.
            if ($interStoreDocument) {
                if ($pharmacist !== null) {
                    PharmacistGate::record(
                        $storeId,
                        $counter?->id,
                        'inter_store_purchase',
                        (string) $purchase->id,
                        (string) $purchase->document_number,
                        $pharmacist,
                        $restrictedLines
                    );
                }

                app(InterStoreDocumentService::class)->markPosted(
                    $interStoreDocument,
                    $purchase,
                    $mismatchReason,
                    $userId
                );
            }

            return $purchase;
        });
    }
}