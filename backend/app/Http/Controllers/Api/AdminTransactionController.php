<?php

namespace App\Http\Controllers\Api;

use App\Models\AuditLog;
use App\Models\CounterShift;
use App\Models\CustomerPayment;
use App\Models\Expense;
use App\Models\GstLockPeriod;
use App\Models\HeldBill;
use App\Models\Invoice;
use App\Models\InvoiceItem;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Purchase;
use App\Models\PurchaseItem;
use App\Models\StockAdjustment;
use App\Models\StockTransfer;
use App\Models\Store;
use App\Models\SupplierPayment;
use App\Services\Parties\SupplierBalanceService;
use App\Models\PaymentAllocation;
use App\Services\Payments\PaymentAllocationService;
use App\Services\Purchase\PurchasePostingService;
use App\Services\Reports\PurchaseRegisterService;
use App\Services\Sales\PharmacistGate;
use App\Services\Sales\SalesReturnPricingService;
use App\Services\Webhook\WebhookOutboxService;
use App\Support\RestrictedDrugResolver;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

class AdminTransactionController
{
    /**
     * Helper to strip clinical fields when store is not a pharmacy.
     */
    protected function sanitizeClinicalFields($record, bool $isPharmacy)
    {
        if ($isPharmacy) {
            return $record;
        }

        if (is_array($record)) {
            unset($record['patient_name'], $record['doctor_name'], $record['doctor_reg_no'], $record['prescription_no'], $record['prescription_date']);
            unset($record['pharmacist_id'], $record['pharmacist_name'], $record['pharmacist_reg_no'], $record['pharmacist_confirmed_at']);
            return $record;
        }

        if ($record instanceof Invoice) {
            $record->patient_name = null;
            $record->doctor_name = null;
            $record->doctor_reg_no = null;
            // A store that sells no scheduled drugs has no pharmacist block at all,
            // so these leave the payload rather than arriving as nulls.
            $record->makeHidden(['pharmacist_id', 'pharmacist_name', 'pharmacist_reg_no', 'pharmacist_confirmed_at']);
            if ($record->relationLoaded('items')) {
                foreach ($record->items as $item) {
                    $item->makeHidden(['is_schedule_h', 'is_schedule_x', 'requires_prescription']);
                }
            }
        }

        return $record;
    }

    /**
     * List sales invoices.
     */
    public function invoices(Request $request): JsonResponse
    {
        $storeId = $request->get('active_store_id');
        $store = $storeId ? Store::find($storeId) : null;
        $isPharmacy = !$store || $store->store_type === 'pharmacy';

        // R6: cross-store lists must carry store identity for the admin store column
        $query = Invoice::with(['items', 'customer:id,name,phone,gstin', 'payments', 'store:id,name,code', 'interStoreDocument.link.buyerStore:id,name'])
            ->when($storeId, fn($q) => $q->where('store_id', $storeId));

        if ($moduleKey = $request->query('module_key')) {
            $query->where('module_key', $moduleKey);
        } else {
            // By default list sales invoices (exclude returns and quotations)
            $query->where(function ($q) {
                $q->whereNull('module_key')
                  ->orWhereNotIn('module_key', ['credit_note', 'sales_return', 'quotation']);
            });
        }

        if ($search = $request->query('search')) {
            $query->where(function ($q) use ($search, $isPharmacy) {
                $q->where('invoice_number', 'like', "%{$search}%")
                  ->orWhere('customer_name', 'like', "%{$search}%");
                if ($isPharmacy) {
                    $q->orWhere('patient_name', 'like', "%{$search}%")
                      ->orWhere('doctor_name', 'like', "%{$search}%");
                }
            });
        }

        if ($status = $request->query('status')) {
            $query->where('status', $status);
        }

        if ($startDate = $request->query('start_date')) {
            $query->whereDate('invoice_date', '>=', $startDate);
        }
        if ($endDate = $request->query('end_date')) {
            $query->whereDate('invoice_date', '<=', $endDate);
        }

        $query->orderBy('invoice_date', 'desc')->orderBy('id', 'desc');

        if ($request->query('export') === 'true') {
            $data = $query->get();
            if (!$isPharmacy) {
                $data->transform(fn($inv) => $this->sanitizeClinicalFields($inv, false));
            }
            return response()->json(['data' => $data]);
        }

        $perPage = min((int) $request->query('per_page', 25), 500);
        $paginated = $query->paginate($perPage);
        $paginated->getCollection()->transform(fn($inv) => $inv->decorateInterStore());
        if (!$isPharmacy) {
            $paginated->getCollection()->transform(fn($inv) => $this->sanitizeClinicalFields($inv, false));
        }

        return response()->json($paginated);
    }

    /**
     * Show single invoice with print data.
     */
    public function showInvoice(Request $request, string $id): JsonResponse
    {
        $invoice = Invoice::with(['items', 'customer', 'store', 'payments', 'cancelledByUser'])
            ->where('id', $id)
            ->orWhere('invoice_number', $id)
            ->firstOrFail();
        $store = $invoice->store ?: ($request->get('active_store_id') ? Store::find($request->get('active_store_id')) : null);
        $isPharmacy = !$store || $store->store_type === 'pharmacy';

        if (!$isPharmacy) {
            $invoice = $this->sanitizeClinicalFields($invoice, false);
        }

        return response()->json($invoice);
    }

    /**
     * Sales Returns & Credit Notes.
     */
    /**
     * Create a sales return (credit note). The original invoice is required so
     * the server can verify remaining returnable quantities in base units and
     * restock the exact batch that was sold.
     */
    public function storeSalesReturn(Request $request): JsonResponse
    {
        // G1-SEC: a counter's device store wins over anything the body or header names.
        $storeId = \App\Support\RequestTenant::storeId($request)
            ?: $request->get('active_store_id')
            ?: $request->header('X-Store-Id')
            ?: $request->user()?->store_id;
        $store = $storeId ? Store::find($storeId) : null;
        if (!$store) {
            return response()->json([
                'success' => false,
                'error' => 'STORE_REQUIRED',
                'message' => 'An active store is required to record a sales return.',
            ], 422);
        }

        $validated = $request->validate([
            'external_id' => 'nullable|string|max:64',
            'original_invoice_id' => 'nullable',
            'original_invoice_number' => 'nullable|string|max:50',
            'customer_phone' => 'nullable|string|max:20',
            'refund_mode' => 'nullable|string|max:30',
            'refund_amount' => 'nullable|numeric|min:0',
            'notes' => 'nullable|string',
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'required',
            'items.*.product_name' => 'nullable|string|max:255',
            'items.*.batch_no' => 'nullable|string|max:50',
            'items.*.expiry_date' => 'nullable|string|max:30',
            'items.*.qty' => 'required|numeric|min:0',
            'items.*.loose_qty' => 'nullable|numeric|min:0',
            'items.*.units_per_pack' => 'nullable|integer|min:1',
            'items.*.rate' => 'nullable|numeric|min:0',
            'items.*.unit_price' => 'nullable|numeric|min:0',
            'items.*.gst_percent' => 'nullable|numeric|min:0',
            'items.*.reason' => 'nullable|string|max:255',
            // A line the operator logged as damaged or quarantined never goes back on
            // the shelf, so the note has to say so or the server restocks a discard.
            'items.*.stock_action' => 'nullable|string|max:30',
            // GAP-02 / PHR-004: a return of a restricted bill is confirmed the
            // same way the sale was.
            'pharmacist_id' => 'nullable',
            'pharmacist_pin' => 'nullable|string|max:64',
        ]);

        // ONL-001: a till keys its note by a durable id, so a retry (or one whose answer was
        // lost) asks about that note instead of filing a second credit against the bill.
        $externalId = trim((string) ($validated['external_id'] ?? ''));
        if ($externalId !== '') {
            $replay = Invoice::where('store_id', $store->id)
                ->where('module_key', 'credit_note')
                ->where('external_id', $externalId)
                ->with(['items', 'charges'])
                ->first();
            if ($replay) {
                return response()->json([
                    'success' => true,
                    'replayed' => true,
                    'credit_note_number' => $replay->invoice_number,
                    'return_id' => $replay->id,
                    'refund_amount' => (float) $replay->grand_total,
                    'invoice' => $replay,
                ]);
            }
        }

        if (empty($validated['original_invoice_id']) && empty($validated['original_invoice_number'])) {
            return response()->json([
                'success' => false,
                'error' => 'ORIGINAL_INVOICE_REQUIRED',
                'message' => 'Select the original invoice before recording a return.',
            ], 422);
        }

        $original = null;
        if (!empty($validated['original_invoice_id'])) {
            $originalId = $validated['original_invoice_id'];
            $original = Invoice::where('store_id', $store->id)
                ->with('items')
                ->where(function ($q) use ($originalId) {
                    $q->where('id', $originalId)->orWhere('external_id', $originalId);
                })
                ->first();
        }
        if (!$original && !empty($validated['original_invoice_number'])) {
            $original = Invoice::where('store_id', $store->id)
                ->with('items')
                ->where('invoice_number', $validated['original_invoice_number'])
                ->first();
        }

        if (!$original) {
            return response()->json([
                'success' => false,
                'error' => 'ORIGINAL_INVOICE_NOT_FOUND',
                'message' => 'The original invoice could not be found in this store.',
            ], 404);
        }
        if ($original->status === 'cancelled' || in_array($original->module_key, ['credit_note', 'sales_return', 'quotation'], true)) {
            return response()->json([
                'success' => false,
                'error' => 'ORIGINAL_INVOICE_NOT_RETURNABLE',
                'message' => 'Returns can only be created against an issued sales invoice.',
            ], 422);
        }

        $alreadyReturned = $this->returnedBaseUnitsByLine($store->id, $original->invoice_number);
        $resolved = [];
        $pricing = app(\App\Services\Sales\SalesReturnPricingService::class);

        // A return is a reversal of the original document, so the split follows
        // the place of supply the customer was actually billed under.
        $storeStateCode = \App\Support\Gst\StateCodes::code($store->state_code) ?: '32';
        $originalPosCode = \App\Support\Gst\StateCodes::code($original->place_of_supply)
            ?: \App\Support\Gst\StateCodes::code($original->store_state_code)
            ?: $storeStateCode;
        $isInterState = $originalPosCode !== $storeStateCode;

        $credits = [
            'subtotal' => 0.0,
            'taxable' => 0.0,
            'discount' => 0.0,
            'cgst' => 0.0,
            'sgst' => 0.0,
            'igst' => 0.0,
            'cess' => 0.0,
            'tax' => 0.0,
            'total' => 0.0,
        ];

        foreach ($validated['items'] as $index => $item) {
            $lineNumber = $index + 1;
            $productId = $item['product_id'];
            $product = Product::where('store_id', $store->id)
                ->where(function ($q) use ($productId) {
                    $q->where('id', $productId)->orWhere('external_id', $productId);
                })
                ->first();
            if (!$product && !empty($item['product_name'])) {
                $product = Product::where('store_id', $store->id)
                    ->where('name', $item['product_name'])
                    ->first();
            }
            if (!$product) {
                return response()->json([
                    'success' => false,
                    'error' => 'PRODUCT_NOT_FOUND',
                    'message' => "Line {$lineNumber}: product not found.",
                    'line' => $lineNumber,
                ], 422);
            }

            $qty = (float) $item['qty'];
            $looseQty = (float) ($item['loose_qty'] ?? 0);
            $unitsPerPack = max(1, (int) ($item['units_per_pack'] ?? 1));
            $baseUnits = ($qty * $unitsPerPack) + $looseQty;
            if ($baseUnits <= 0) {
                return response()->json([
                    'success' => false,
                    'error' => 'RETURN_QTY_REQUIRED',
                    'message' => "Line {$lineNumber}: enter a return quantity greater than zero.",
                    'line' => $lineNumber,
                ], 422);
            }

            $batchNo = $item['batch_no'] ?? null;
            $productItems = $original->items->filter(
                fn($oi) => (string) $oi->product_id === (string) $product->id
            );
            $originalItem = $productItems->first(
                fn($oi) => !empty($batchNo) && $oi->batch_no === $batchNo
            ) ?: $productItems->first();

            if (!$originalItem) {
                return response()->json([
                    'success' => false,
                    'error' => 'LINE_NOT_ON_INVOICE',
                    'message' => "Line {$lineNumber}: '{$product->name}' was not sold on this invoice.",
                    'line' => $lineNumber,
                ], 422);
            }

            $batchNo = $batchNo ?: $originalItem->batch_no;
            $lineKey = $product->id . '_' . ($batchNo ?? '');
            $soldBase = $this->baseUnits(
                $originalItem->qty,
                $originalItem->loose_qty,
                $originalItem->units_per_pack
            );
            $remaining = $soldBase - ($alreadyReturned[$lineKey] ?? 0);
            if ($baseUnits > $remaining) {
                return response()->json([
                    'success' => false,
                    'error' => 'RETURN_QTY_EXCEEDS',
                    'message' => "Line {$lineNumber}: cannot return {$baseUnits} units of {$product->name}. Only {$remaining} remain returnable.",
                    'line' => $lineNumber,
                    'remaining' => $remaining,
                ], 422);
            }

            $rate = (float) ($originalItem->unit_price ?? $item['rate'] ?? $item['unit_price'] ?? $product->sel_rate ?? 0);
            // The bill's price is per pack (per unit on a loose-rate line); the note's quantity
            // may be counted in another size, so the price is restated in the note's own.
            $perBaseUnit = $rate / ($originalItem->rate_basis === 'loose_rate' ? 1 : max(1, (int) $originalItem->units_per_pack));
            $rate = round($perBaseUnit * $unitsPerPack, 2);
            $gstPercent = (float) ($originalItem->gst_percent ?? $item['gst_percent'] ?? $product->gst_percent ?? 0);

            // Credit the share of the line that was really charged — its taxable
            // value, tax components and discount — never a fresh price.
            $credit = $pricing->reverseLine(
                $originalItem,
                $soldBase,
                (float) ($alreadyReturned[$lineKey] ?? 0),
                $baseUnits,
                $isInterState
            );

            $credits['subtotal'] += $credit['total_amount'] + $credit['discount_amount'];
            $credits['taxable'] += $credit['taxable_amount'];
            $credits['discount'] += $credit['discount_amount'];
            $credits['cgst'] += $credit['cgst_amount'];
            $credits['sgst'] += $credit['sgst_amount'];
            $credits['igst'] += $credit['igst_amount'];
            $credits['cess'] += $credit['cess_amount'];
            $credits['tax'] += $credit['tax_amount'];
            $credits['total'] += $credit['total_amount'];

            $resolved[] = [
                'product' => $product,
                'qty' => $qty,
                'loose_qty' => $looseQty,
                'units_per_pack' => $unitsPerPack,
                'base_units' => $baseUnits,
                'batch_no' => $batchNo,
                'stock_action' => $item['stock_action'] ?? null,
                'expiry_date' => $item['expiry_date'] ?? $originalItem->expiry_date,
                'unit_price' => $rate,
                'gst_percent' => $gstPercent,
                'cess_rate' => (float) ($originalItem->cess_rate ?? 0),
                'credit' => $credit,
            ];
        }

        // PHR-004: a restricted drug comes back over the same registration that
        // let it out. A bill written before the rule recorded nobody, so any
        // live pharmacist of the store may still reverse it.
        $restrictedItems = RestrictedDrugResolver::forLines((int) $store->id, $validated['items']);
        $pharmacist = PharmacistGate::require(
            (int) $store->id,
            $original->counter_id !== null ? (int) $original->counter_id : null,
            $restrictedItems,
            $validated['pharmacist_id'] ?? null,
            $validated['pharmacist_pin'] ?? null,
            'return',
            $original
        );

        $totals = [
            'subtotal' => round($credits['subtotal'], 2),
            'taxable' => round($credits['taxable'], 2),
            'discount' => round($credits['discount'], 2),
            'cgst' => round($credits['cgst'], 2),
            'sgst' => round($credits['sgst'], 2),
            'igst' => round($credits['igst'], 2),
            'cess' => round($credits['cess'], 2),
            'tax' => round($credits['tax'], 2),
            // A credit note has already been settled by the sale it reverses, so
            // it is never rounded to the nearest rupee.
            'total' => round($credits['total'], 2),
        ];

        // EXP-02: the income ledgers billed on the sale come back with it, pro-rata to the
        // value this note returns — and never below what earlier notes already gave back.
        [$chargeLines, $chargeRows] = app(\App\Services\Sales\SalesChargeReversalService::class)
            ->calculate((int) $store->id, $original, null, (float) $totals['taxable']);
        foreach ($chargeRows as $row) {
            // Rows are stored negative, so the note's positive header shrinks by what the
            // ledger gave back.
            $totals['taxable'] = round($totals['taxable'] - $row['taxable_amount'], 2);
            $totals['cgst'] = round($totals['cgst'] - $row['cgst_amount'], 2);
            $totals['sgst'] = round($totals['sgst'] - $row['sgst_amount'], 2);
            $totals['igst'] = round($totals['igst'] - $row['igst_amount'], 2);
            $totals['cess'] = round($totals['cess'] - $row['cess_amount'], 2);
            $totals['tax'] = round(
                $totals['tax'] - $row['cgst_amount'] - $row['sgst_amount'] - $row['igst_amount'] - $row['cess_amount'],
                2
            );
            $totals['total'] = round($totals['total'] - $row['total_amount'], 2);
        }

        // A refund is either money handed back or credit held for a customer. Money can only go
        // back as far as money came in on the bill; credit needs somebody to hold it.
        $refunded = (float) Invoice::where('store_id', $store->id)
            ->whereIn('module_key', ['credit_note', 'sales_return'])
            ->where('original_invoice_id', $original->id)
            ->where('status', '!=', 'cancelled')
            ->sum('paid_amount');
        // Wallet is store credit: what it paid goes back as credit, never as money.
        $fromWallet = (float) $original->payments()
            ->where('payment_mode', 'Wallet')
            ->where(fn ($q) => $q->where('status', '!=', 'refunded')->orWhereNull('status'))
            ->sum('amount');
        $refundable = max(0.0, round((float) $original->paid_amount - $fromWallet - $refunded, 2));
        // Asked nothing, the note takes the form the money on the bill allows.
        $refundMode = $validated['refund_mode']
            ?? ($totals['total'] <= $refundable + 0.01 ? 'Cash' : 'Credit Adjust');
        $onAccount = in_array(
            str_replace(' ', '_', strtolower(trim($refundMode))),
            ['credit', 'credit_adjust', 'store_credit'],
            true
        );
        $customer = $original->customer_id ? \App\Models\Party::find($original->customer_id) : null;
        if ($onAccount) {
            $name = strtolower((string) ($customer->name ?? ''));
            $registered = $customer && !str_contains($name, 'walk-in') && !str_contains($name, 'walk in');
            // A bill still owed can be reduced whoever owes it (a walk-in bill never is); credit
            // left over on a paid bill needs an account to sit on.
            $stillOwed = (float) $original->grand_total - (float) $original->paid_amount > 0.01;
            if (!$registered && !$stillOwed) {
                return response()->json([
                    'success' => false,
                    'error' => 'REFUND_NEEDS_CUSTOMER',
                    'message' => "{$refundMode} needs a registered customer on the bill. Refund a walk-in bill by Cash, UPI or Card.",
                ], 422);
            }
        } else {
            if ($totals['total'] > $refundable + 0.01) {
                return response()->json([
                    'success' => false,
                    'error' => 'REFUND_EXCEEDS_PAID',
                    'message' => 'Only ₹' . number_format($refundable, 2) . ' paid on this bill is left to refund. Use Credit Adjust to take the return off what the customer owes.',
                ], 422);
            }
        }

        $result = DB::transaction(function () use ($store, $original, $validated, $resolved, $totals, $pharmacist, $restrictedItems, $chargeLines, $chargeRows, $externalId, $onAccount, $refundMode, $customer) {
            // DOC-001: the credit note's own number comes from the store's sales_return
            // series, drawn in this transaction so a rollback consumes nothing.
            $allocation = app(\App\Services\DocumentNumbering\NumberAllocator::class)->reserve(
                (int) $store->id,
                'sales_return',
                Carbon::now($store->timezone ?: 'Asia/Kolkata')->toDateString(),
                ['document_table' => 'invoices']
            );

            $invoice = Invoice::create([
                'store_id' => $store->id,
                'counter_id' => $original->counter_id,
                'user_id' => $original->user_id,
                // PHR-005: the return names whoever vouched for taking the
                // restricted drug back, which is the sale's own pharmacist.
                'pharmacist_id' => $pharmacist['pharmacist_id'] ?? null,
                'pharmacist_name' => $pharmacist['pharmacist_name'] ?? null,
                'pharmacist_reg_no' => $pharmacist['pharmacist_reg_no'] ?? null,
                'pharmacist_confirmed_at' => $pharmacist['pharmacist_confirmed_at'] ?? null,
                'module_key' => 'credit_note',
                'invoice_number' => $allocation->number,
                'invoice_date' => Carbon::now($store->timezone ?: 'Asia/Kolkata')->toDateString(),
                'customer_id' => $original->customer_id,
                'customer_name' => $original->customer_name,
                'customer_phone' => $validated['customer_phone'] ?? $original->customer_phone,
                'customer_gstin' => $original->customer_gstin,
                'place_of_supply' => $original->place_of_supply,
                'subtotal' => $totals['subtotal'],
                'taxable_subtotal' => $totals['taxable'],
                'discount_total' => $totals['discount'],
                'tax_total' => $totals['tax'],
                'cgst_total' => $totals['cgst'],
                'sgst_total' => $totals['sgst'],
                'igst_total' => $totals['igst'],
                'cess_total' => $totals['cess'],
                'round_off' => 0,
                'grand_total' => $totals['total'],
                'paid_amount' => $onAccount ? 0 : $totals['total'],
                'payment_mode' => $refundMode,
                'status' => 'issued',
                'counter_code' => $original->counter_code,
                'store_state_code' => $store->state_code ?: '32',
                'original_invoice_id' => $original->id,
                'original_invoice_number' => $original->invoice_number,
                'external_id' => $externalId !== '' ? $externalId : null,
            ]);

            app(\App\Services\DocumentNumbering\NumberAllocator::class)
                ->attach($allocation, 'invoices', (int) $invoice->id);

            $itemIdsByLine = [];
            foreach ($resolved as $index => $line) {
                $credit = $line['credit'];
                $item = InvoiceItem::create([
                    'invoice_id' => $invoice->id,
                    'product_id' => $line['product']->id,
                    'product_name' => $line['product']->name,
                    'batch_no' => $line['batch_no'],
                    'expiry_date' => $line['expiry_date'],
                    'qty' => $line['qty'],
                    'loose_qty' => $line['loose_qty'],
                    'units_per_pack' => $line['units_per_pack'],
                    'unit_price' => $line['unit_price'],
                    'stock_action' => $line['stock_action'],
                    'mrp' => $line['product']->mrp ?? $line['unit_price'],
                    'discount_percent' => 0,
                    'discount_amount' => $credit['discount_amount'],
                    'taxable_amount' => $credit['taxable_amount'],
                    'gst_percent' => $line['gst_percent'],
                    'cgst_amount' => $credit['cgst_amount'],
                    'sgst_amount' => $credit['sgst_amount'],
                    'igst_amount' => $credit['igst_amount'],
                    'cess_rate' => $line['cess_rate'],
                    'cess_amount' => $credit['cess_amount'],
                    'tax_amount' => $credit['tax_amount'],
                    'total_amount' => $credit['total_amount'],
                ]);

                $itemIdsByLine[(string) $index] = (int) $item->id;

                // A damaged or quarantined return never goes back on the shelf.
                if (!$item->restocksShelf()) {
                    continue;
                }

                $batch = ProductBatch::where('store_id', $store->id)
                    ->where('product_id', $line['product']->id)
                    ->where('batch_no', $line['batch_no'])
                    ->lockForUpdate()
                    ->first();
                if ($batch) {
                    $batch->increment('stock_qty', $line['base_units']);
                }
                $line['product']->increment('current_stock', $line['base_units']);

                \App\Models\StockLedgerEntry::create([
                    'store_id' => $store->id,
                    'product_id' => $line['product']->id,
                    'batch_id' => $batch?->id,
                    'counter_id' => $original->counter_id,
                    'counter_code' => $original->counter_code,
                    'location_name' => $original->location_name,
                    'event_type' => 'SALES_RETURN',
                    'qty_delta' => $line['base_units'],
                    'reference_type' => 'CREDIT_NOTE',
                    'reference_id' => (string) $invoice->id,
                    'balance_after' => $batch ? $batch->stock_qty : $line['product']->current_stock,
                ]);
            }

            if ($onAccount) {
                $customer?->decrement('current_balance', $totals['total']);
            }

            if ($chargeLines !== []) {
                app(\App\Services\Sales\InvoiceChargeService::class)->post(
                    $invoice,
                    $chargeLines,
                    [],
                    [
                        'place_of_supply' => $original->place_of_supply,
                        'lines' => [],
                        'charges' => $chargeRows,
                    ],
                    $itemIdsByLine,
                    $original->user_id ?? null,
                    'ret-' . $invoice->id
                );
            }

            // PHR-005: the confirmation is filed with the credit note it released.
            if ($pharmacist !== null) {
                PharmacistGate::record(
                    (int) $store->id,
                    $original->counter_id !== null ? (int) $original->counter_id : null,
                    PharmacistGate::DOCUMENT_RETURN,
                    (string) $invoice->id,
                    (string) $invoice->invoice_number,
                    $pharmacist,
                    $restrictedItems
                );
            }

            return $invoice->load(['items', 'charges']);
        });

        // IST-014: a return against an invoice that travelled to a linked store
        // takes its inter-store document along.
        app(\App\Services\Trading\InterStoreDocumentService::class)->propagateSalesReturn($result, $request->user()?->id);

        return response()->json([
            'success' => true,
            'credit_note_number' => $result->invoice_number,
            'return_id' => $result->id,
            'refund_amount' => $result->grand_total,
            'invoice' => $result,
        ], 201);
    }

    private function baseUnits($qty, $looseQty, $unitsPerPack): float
    {
        return SalesReturnPricingService::baseUnits($qty, $looseQty, $unitsPerPack);
    }

    /** Base units already returned per `productId_batchNo` for an invoice. */
    private function returnedBaseUnitsByLine(int $storeId, string $invoiceNumber): array
    {
        return app(SalesReturnPricingService::class)->returnedBaseUnits($storeId, $invoiceNumber);
    }

    public function returns(Request $request): JsonResponse
    {
        $storeId = $request->get('active_store_id');
        $store = $storeId ? Store::find($storeId) : null;
        $isPharmacy = !$store || $store->store_type === 'pharmacy';

        $query = Invoice::with(['items', 'customer:id,name,phone,gstin', 'payments', 'store:id,name,code'])
            ->where(function ($q) {
                $q->whereIn('module_key', ['credit_note', 'sales_return'])
                  ->orWhere('grand_total', '<', 0);
            })
            ->when($storeId, fn($q) => $q->where('store_id', $storeId));

        if ($search = $request->query('search')) {
            $query->where(function ($q) use ($search) {
                $q->where('invoice_number', 'like', "%{$search}%")
                  ->orWhere('customer_name', 'like', "%{$search}%");
            });
        }

        if ($startDate = $request->query('start_date')) {
            $query->whereDate('invoice_date', '>=', $startDate);
        }
        if ($endDate = $request->query('end_date')) {
            $query->whereDate('invoice_date', '<=', $endDate);
        }

        $query->orderBy('invoice_date', 'desc')->orderBy('id', 'desc');

        if ($request->query('export') === 'true') {
            $data = $query->get();
            if (!$isPharmacy) {
                $data->transform(fn($inv) => $this->sanitizeClinicalFields($inv, false));
            }
            return response()->json(['data' => $data]);
        }

        $perPage = min((int) $request->query('per_page', 25), 500);
        $paginated = $query->paginate($perPage);
        if (!$isPharmacy) {
            $paginated->getCollection()->transform(fn($inv) => $this->sanitizeClinicalFields($inv, false));
        }

        return response()->json($paginated);
    }

    /**
     * Quotations & Estimates.
     */
    public function quotations(Request $request): JsonResponse
    {
        $storeId = $request->get('active_store_id');
        $store = $storeId ? Store::find($storeId) : null;
        $isPharmacy = !$store || $store->store_type === 'pharmacy';

        $query = Invoice::with(['items', 'customer:id,name,phone,gstin', 'store:id,name,code'])
            ->where('module_key', 'quotation')
            ->when($storeId, fn($q) => $q->where('store_id', $storeId));

        if ($search = $request->query('search')) {
            $query->where(function ($q) use ($search) {
                $q->where('invoice_number', 'like', "%{$search}%")
                  ->orWhere('customer_name', 'like', "%{$search}%");
            });
        }

        if ($status = $request->query('status')) {
            $query->where('status', $status);
        }

        if ($startDate = $request->query('start_date')) {
            $query->whereDate('invoice_date', '>=', $startDate);
        }
        if ($endDate = $request->query('end_date')) {
            $query->whereDate('invoice_date', '<=', $endDate);
        }

        $query->orderBy('invoice_date', 'desc')->orderBy('id', 'desc');

        if ($request->query('export') === 'true') {
            $data = $query->get();
            if (!$isPharmacy) {
                $data->transform(fn($inv) => $this->sanitizeClinicalFields($inv, false));
            }
            return response()->json(['data' => $data]);
        }

        $perPage = min((int) $request->query('per_page', 25), 500);
        $paginated = $query->paginate($perPage);
        if (!$isPharmacy) {
            $paginated->getCollection()->transform(fn($inv) => $this->sanitizeClinicalFields($inv, false));
        }

        return response()->json($paginated);
    }

    public function storeQuotation(Request $request): JsonResponse
    {
        return $this->saveQuotation($request);
    }

    public function updateQuotation(Request $request, int $id): JsonResponse
    {
        $quotation = Invoice::where('module_key', 'quotation')->find($id);
        if (!$quotation) {
            return response()->json(['message' => 'Quotation not found.'], 404);
        }

        return $this->saveQuotation($request, $quotation);
    }

    public function destroyQuotation(Request $request, int $id): JsonResponse
    {
        $quotation = Invoice::where('module_key', 'quotation')->find($id);
        if (!$quotation) {
            return response()->json(['message' => 'Quotation not found.'], 404);
        }

        $this->assertStoreAccess($request, (int) $quotation->store_id);

        if ($quotation->status === 'converted') {
            return response()->json(['message' => 'Converted quotations cannot be deleted.'], 422);
        }

        $snapshot = $quotation->only(['invoice_number', 'customer_name', 'grand_total', 'status']);
        $storeId = (int) $quotation->store_id;
        InvoiceItem::where('invoice_id', $quotation->id)->delete();
        $quotation->delete();

        AuditLog::log('delete_quotation', 'Invoice', (string) $id, $snapshot, null, $storeId, $request->user()?->id);

        return response()->json(['success' => true, 'message' => 'Quotation deleted.']);
    }

    public function convertQuotation(Request $request, int $id): JsonResponse
    {
        $quotation = Invoice::with('items')->where('module_key', 'quotation')->find($id);
        if (!$quotation) {
            return response()->json(['message' => 'Quotation not found.'], 404);
        }

        $this->assertStoreAccess($request, (int) $quotation->store_id);

        if ($quotation->status === 'converted') {
            return response()->json(['message' => 'This quotation has already been converted.'], 422);
        }
        if ($quotation->status === 'cancelled') {
            return response()->json(['message' => 'Cancelled quotations cannot be converted.'], 422);
        }
        if (!$quotation->customer_id) {
            return response()->json([
                'message' => 'Attach a registered customer to the quotation before converting it to a credit invoice.',
            ], 422);
        }

        DB::beginTransaction();
        try {
            // DOC-001: the converted bill is a sales invoice and takes the store's
            // next invoice number, not a number of its own making.
            $allocation = app(\App\Services\DocumentNumbering\NumberAllocator::class)->reserve(
                (int) $quotation->store_id,
                'sales_invoice',
                now()->toDateString(),
                ['document_table' => 'invoices']
            );

            $invoice = Invoice::create([
                'store_id' => $quotation->store_id,
                'module_key' => 'invoice',
                'invoice_number' => $allocation->number,
                'invoice_date' => now()->toDateString(),
                'customer_id' => $quotation->customer_id,
                'customer_name' => $quotation->customer_name,
                'customer_phone' => $quotation->customer_phone,
                'customer_gstin' => $quotation->customer_gstin,
                'place_of_supply' => $quotation->place_of_supply,
                'subtotal' => $quotation->subtotal,
                'taxable_subtotal' => $quotation->taxable_subtotal,
                'discount_total' => $quotation->discount_total,
                'tax_total' => $quotation->tax_total,
                'cgst_total' => $quotation->cgst_total,
                'sgst_total' => $quotation->sgst_total,
                'igst_total' => $quotation->igst_total,
                'cess_total' => $quotation->cess_total,
                'round_off' => $quotation->round_off,
                'grand_total' => $quotation->grand_total,
                'paid_amount' => 0,
                'payment_mode' => 'Credit',
                'status' => 'issued',
            ]);

            app(\App\Services\DocumentNumbering\NumberAllocator::class)
                ->attach($allocation, 'invoices', (int) $invoice->id);

            foreach ($quotation->items as $item) {
                InvoiceItem::create([
                    'invoice_id' => $invoice->id,
                    'product_id' => $item->product_id,
                    'product_name' => $item->product_name,
                    'batch_no' => $item->batch_no,
                    'expiry_date' => $item->expiry_date,
                    'qty' => $item->qty,
                    'loose_qty' => $item->loose_qty ?? 0,
                    'free_qty' => $item->free_qty ?? 0,
                    'free_loose_qty' => $item->free_loose_qty ?? 0,
                    'units_per_pack' => $item->units_per_pack ?? 1,
                    'unit_price' => $item->unit_price,
                    'mrp' => $item->mrp ?? null,
                    'discount_percent' => $item->discount_percent,
                    'discount_amount' => $item->discount_amount,
                    'taxable_amount' => $item->taxable_amount,
                    'gst_percent' => $item->gst_percent,
                    'cgst_amount' => $item->cgst_amount,
                    'sgst_amount' => $item->sgst_amount,
                    'igst_amount' => $item->igst_amount,
                    'cess_amount' => $item->cess_amount,
                    'tax_amount' => $item->tax_amount,
                    'total_amount' => $item->total_amount,
                ]);
            }

            $quotation->update([
                'status' => 'converted',
                'version' => (int) $quotation->version + 1,
            ]);

            Party::whereKey($quotation->customer_id)->increment('current_balance', (float) $quotation->grand_total);

            AuditLog::log(
                'convert_quotation',
                'Invoice',
                (string) $quotation->id,
                ['status' => 'issued'],
                ['status' => 'converted', 'invoice_id' => $invoice->id, 'invoice_number' => $invoice->invoice_number],
                (int) $quotation->store_id,
                $request->user()?->id
            );

            DB::commit();

            return response()->json([
                'success' => true,
                'message' => 'Quotation converted to credit invoice.',
                'invoice' => $invoice->fresh()->load('items'),
                'quotation' => $quotation->fresh(),
            ], 201);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['message' => 'Conversion failed: ' . $e->getMessage()], 500);
        }
    }

    private function saveQuotation(Request $request, ?Invoice $quotation = null): JsonResponse
    {
        $validated = $request->validate([
            'customer_id' => 'nullable|integer|exists:parties,id',
            'customer_name' => 'nullable|string|max:190',
            'customer_phone' => 'nullable|string|max:30',
            'customer_gstin' => 'nullable|string|max:20',
            'place_of_supply' => 'nullable|string|max:60',
            'invoice_date' => 'required|date',
            'valid_until' => 'nullable|date',
            'status' => 'nullable|in:draft,issued',
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'nullable',
            'items.*.product_name' => 'required|string|max:190',
            'items.*.hsn_code' => 'nullable|string|max:20',
            // A line sold only in loose units has no whole packs.
            'items.*.qty' => 'required|numeric|min:' . ($quotation ? '0' : '0.01'),
            'items.*.unit_price' => 'required|numeric|min:0',
            'items.*.discount_percent' => 'nullable|numeric|min:0|max:100',
            'items.*.discount_amount' => 'nullable|numeric|min:0',
            'items.*.gst_percent' => 'nullable|numeric|min:0|max:50',
        ]);

        if ($quotation && !in_array($quotation->status, ['draft', 'issued'], true)) {
            return response()->json(['message' => "A {$quotation->status} quotation cannot be edited."], 422);
        }

        $storeId = $quotation
            ? (int) $quotation->store_id
            : $this->resolveTransactionStoreId($request);

        $this->assertStoreAccess($request, $storeId);

        $writer = app(\App\Services\Quotations\QuotationWriter::class);

        // An edit keeps what the panel's form does not show: how the rates treat GST, the
        // discounts, and each line's product, batch and loose units.
        if ($quotation) {
            $quotation->loadMissing('items');
            $validated['tax_mode'] = $writer->storedTaxMode($quotation);
            $validated['bill_discount_amount'] = $writer->storedBillDiscount($quotation);
            $validated['items'] = $this->keepUnshownLineFields($validated['items'], $quotation);
        }

        try {
            $target = $writer->save(
                $validated,
                $storeId,
                Store::find($storeId),
                $quotation,
                $request->user()?->id
            );
        } catch (\Throwable $e) {
            return response()->json(['message' => 'Failed to save quotation: ' . $e->getMessage()], 500);
        }

        return response()->json([
            'success' => true,
            'message' => $quotation ? 'Quotation updated.' : 'Quotation created.',
            'quotation' => $target->fresh()->load('items', 'customer:id,name,phone,gstin'),
        ], $quotation ? 200 : 201);
    }

    private function keepUnshownLineFields(array $items, Invoice $quotation): array
    {
        $old = $quotation->items->values()->all();

        foreach ($items as &$item) {
            foreach ($old as $key => $line) {
                if ($line->product_name !== $item['product_name']) {
                    continue;
                }
                unset($old[$key]);

                $item['product_id'] = $item['product_id'] ?? $line->product_id;
                $item['batch_no'] = $line->batch_no;
                $item['expiry_date'] = $line->expiry_date ? Carbon::parse($line->expiry_date)->toDateString() : null;
                $item['loose_qty'] = (float) $line->loose_qty;
                $item['units_per_pack'] = (int) $line->units_per_pack;
                $item['discount_percent'] = (float) $line->discount_percent;
                // A percentage is worked out again on the new figures; a rupee discount stays.
                $item['discount_amount'] = (float) $line->discount_percent > 0 ? 0 : (float) $line->discount_amount;
                break;
            }
        }

        return $items;
    }

    /**
     * Cancel an invoice with stock restoration, ledger adjustment, and GST lock verification.
     */
    public function cancelInvoice(Request $request, string $id): JsonResponse
    {
        $invoice = Invoice::with('items')->findOrFail($id);

        if ($invoice->status === 'cancelled') {
            return response()->json(['message' => 'Invoice is already cancelled.'], 422);
        }

        $request->validate([
            'reason' => 'required|string|min:5',
        ]);

        // 1. Verify GST period lock
        $invoiceMonth = Carbon::parse($invoice->invoice_date)->format('Y-m');
        $isLocked = GstLockPeriod::where('store_id', $invoice->store_id)
            ->where('period_month', $invoiceMonth)
            ->where('is_locked', true)
            ->exists();

        if ($isLocked) {
            return response()->json([
                'message' => "GST statutory lock active for period {$invoiceMonth}. Invoices in locked periods cannot be cancelled.",
                'period_month' => $invoiceMonth,
            ], 422);
        }

        // G12: one closed-day rule for every path that reverses a bill — the panel
        // included. A super administrator can still override, and that leaves an
        // audit row; everyone else reopens the day first.
        app(\App\Services\DayClose\StoreDayCloseService::class)->assertDayNotClosed(
            (int) $invoice->store_id,
            $invoice->invoice_date?->toDateString(),
            'admin_invoice_cancel'
        );

        DB::beginTransaction();
        try {
            // 2. Restore stock: what was sold less what its returns already brought back, by
            // the same count the till's cancel uses.
            $units = app(\App\Services\Sales\InvoiceCancellationService::class)->unitsToRestore($invoice);
            foreach ($invoice->items as $item) {
                $qty = $units[(int) $item->id] ?? 0.0;
                if (abs($qty) < 0.0001) {
                    continue;
                }

                Product::find($item->product_id)?->increment('current_stock', $qty);

                if ($item->batch_no) {
                    ProductBatch::where('store_id', $invoice->store_id)
                        ->where('product_id', $item->product_id)
                        ->where('batch_no', $item->batch_no)
                        ->increment('stock_qty', $qty);
                }
            }

            // 3. Update customer ledger if customer is linked, by the till's own rule.
            app(\App\Services\Sales\InvoiceCancellationService::class)->reverseCustomerBalance($invoice);

            // PAY-05: a receipt that settled this bill is free again.
            app(PaymentAllocationService::class)->releaseForDocument(
                PaymentAllocation::DOCUMENT_INVOICE,
                (int) $invoice->id,
                $request->user()?->id
            );

            // 4. Update invoice status
            $oldStatus = $invoice->status;
            $invoice->update([
                'status' => 'cancelled',
                'cancel_reason' => $request->input('reason'),
                'cancelled_at' => now(),
                'cancelled_by' => $request->user() ? $request->user()->id : null,
                'version' => $invoice->version + 1,
            ]);

            // 5. Tamper-evident audit log entry
            AuditLog::log(
                'cancel_invoice',
                'Invoice',
                (string)$invoice->id,
                ['status' => $oldStatus],
                [
                    'status' => 'cancelled',
                    'reason' => $request->input('reason'),
                    'stock_restored' => true,
                    'customer_ledger_updated' => (bool)$invoice->customer_id,
                ],
                $invoice->store_id
            );

            DB::commit();

            return response()->json([
                'success' => true,
                'status' => 'cancelled',
                'message' => "Invoice {$invoice->invoice_number} cancelled. Stock restored, customer ledger adjusted, and audit entry generated.",
                'invoice' => $invoice,
            ]);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['message' => 'Failed to cancel invoice: ' . $e->getMessage()], 500);
        }
    }

    /**
     * Controlled invoice update (only if GST period not locked).
     */
    public function updateInvoice(Request $request, string $id): JsonResponse
    {
        $invoice = Invoice::findOrFail($id);

        if ($request->has('version') && (int)$request->input('version') !== (int)$invoice->version) {
            return response()->json([
                'message' => 'Conflict warning: This invoice was modified or synced concurrently.',
                'current_version' => $invoice->version,
            ], 409);
        }

        $invoiceMonth = Carbon::parse($invoice->invoice_date)->format('Y-m');
        $isLocked = GstLockPeriod::where('store_id', $invoice->store_id)
            ->where('period_month', $invoiceMonth)
            ->where('is_locked', true)
            ->exists();

        if ($isLocked) {
            return response()->json([
                'message' => "GST period {$invoiceMonth} is locked. Edits are strictly forbidden.",
            ], 422);
        }

        $validated = $request->validate([
            'patient_name' => 'nullable|string',
            'doctor_name' => 'nullable|string',
            'doctor_reg_no' => 'nullable|string',
            'payment_mode' => 'nullable|string',
        ]);

        $oldValues = $invoice->only(array_keys($validated));
        $validated['version'] = $invoice->version + 1;
        $invoice->update($validated);

        AuditLog::log('edit_invoice', 'Invoice', (string)$invoice->id, $oldValues, $validated, $invoice->store_id);

        return response()->json($invoice);
    }

    /**
     * Purchases list and details.
     */
    public function purchases(Request $request): JsonResponse
    {
        $storeId = $request->get('active_store_id');
        $query = Purchase::with(['items', 'charges', 'supplier', 'store:id,name,code'])
            ->where(function ($q) {
                $q->whereNull('module_key')
                  ->orWhere('module_key', 'purchase')
                  ->orWhereNotIn('module_key', ['debit_note', 'purchase_return', 'purchase_order', 'order']);
            })
            ->when($storeId, fn($q) => $q->where('store_id', $storeId));

        if ($search = $request->query('search')) {
            $query->where(function ($q) use ($search) {
                $q->where('invoice_number', 'like', "%{$search}%")
                  ->orWhere('document_number', 'like', "%{$search}%")
                  ->orWhere('supplier_invoice_no', 'like', "%{$search}%")
                  ->orWhere('supplier_name', 'like', "%{$search}%");
            });
        }

        $query->orderBy('invoice_date', 'desc')->orderBy('id', 'desc');

        if ($request->query('export') === 'true') {
            return response()->json(['data' => $this->withChargeRegister($query->get())]);
        }

        $perPage = min((int) $request->query('per_page', 25), 500);
        $page = $query->paginate($perPage);
        $this->withChargeRegister($page->getCollection());

        return response()->json($page);
    }

    /**
     * REP-007: every register row answers "what did I buy" and "what else did the bill make me
     * pay" as two blocks, so the totals reconcile to the payable instead of hiding inside it.
     */
    private function withChargeRegister(\Illuminate\Support\Collection $purchases): \Illuminate\Support\Collection
    {
        $register = new PurchaseRegisterService();

        foreach ($purchases as $purchase) {
            $purchase->setAttribute('charge_register', $register->summary($purchase));
        }

        return $purchases;
    }

    public function showPurchase(string $id): JsonResponse
    {
        $purchase = Purchase::with(['items', 'charges', 'supplier', 'store'])->findOrFail($id);
        $this->withChargeRegister(collect([$purchase]));

        return response()->json($purchase);
    }

    /**
     * Purchase Returns & Debit Notes.
     */
    public function purchaseReturns(Request $request): JsonResponse
    {
        $storeId = $request->get('active_store_id');
        $query = Purchase::with(['items', 'supplier', 'store:id,name,code'])
            ->whereIn('module_key', ['debit_note', 'purchase_return'])
            ->when($storeId, fn($q) => $q->where('store_id', $storeId));

        if ($search = $request->query('search')) {
            $query->where(function ($q) use ($search) {
                $q->where('invoice_number', 'like', "%{$search}%")
                  ->orWhere('supplier_name', 'like', "%{$search}%");
            });
        }

        $query->orderBy('invoice_date', 'desc')->orderBy('id', 'desc');

        if ($request->query('export') === 'true') {
            return response()->json(['data' => $query->get()]);
        }

        $perPage = min((int) $request->query('per_page', 25), 500);
        return response()->json($query->paginate($perPage));
    }

    /**
     * A debit note posted at the server: goods go back to the supplier, his payable
     * shrinks, and the note takes the store's next purchase_return number (DOC-001).
     */
    public function storePurchaseReturn(Request $request): JsonResponse
    {
        $storeId = \App\Support\RequestTenant::requireStoreId($request);
        $store = Store::find($storeId);

        $validated = $request->validate([
            'external_id' => 'nullable|string|max:64',
            'original_purchase_id' => 'nullable',
            'original_purchase_number' => 'nullable|string|max:50',
            'notes' => 'nullable|string|max:1000',
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'required',
            'items.*.product_name' => 'nullable|string|max:255',
            'items.*.batch_no' => 'nullable|string|max:50',
            'items.*.expiry_date' => 'nullable|string|max:30',
            'items.*.hsn_code' => 'nullable|string|max:20',
            'items.*.qty' => 'required|numeric|min:0.01',
            'items.*.loose_qty' => 'nullable|numeric|min:0',
            'items.*.units_per_pack' => 'nullable|integer|min:1',
            'items.*.purchase_rate' => 'nullable|numeric|min:0',
            'items.*.gst_percent' => 'nullable|numeric|min:0',
        ]);

        // ONL-001: a till keys its note by a durable id, so a retry (or one whose answer was
        // lost) asks about that note instead of filing a second debit against the bill.
        $externalId = trim((string) ($validated['external_id'] ?? ''));
        if ($externalId !== '') {
            $replay = Purchase::where('store_id', $storeId)
                ->where('module_key', 'purchase_return')
                ->where('external_id', $externalId)
                ->first();
            if ($replay) {
                return response()->json([
                    'success' => true,
                    'replayed' => true,
                    'return_number' => $replay->invoice_number,
                    'purchase_return' => $replay->load('items'),
                ]);
            }
        }

        $original = $this->resolveReturnedPurchase($storeId, $validated);
        if ($original === null) {
            return response()->json([
                'success' => false,
                'error' => 'ORIGINAL_PURCHASE_NOT_FOUND',
                'message' => 'The inward bill this return is against could not be found in this store.',
            ], 404);
        }
        if (strtolower((string) $original->status) === 'cancelled') {
            return response()->json([
                'success' => false,
                'error' => 'ORIGINAL_PURCHASE_CANCELLED',
                'message' => 'A cancelled inward bill cannot be returned against.',
            ], 422);
        }

        // Lines are resolved against the original bill so price and GST come from what the
        // supplier actually charged, not from today's master.
        $originalItems = PurchaseItem::where('purchase_id', $original->id)->get();
        $resolved = [];
        foreach ($validated['items'] as $index => $item) {
            $lineNumber = $index + 1;
            $product = Product::where('store_id', $storeId)
                ->where(function ($q) use ($item) {
                    $q->where('id', $item['product_id'])->orWhere('external_id', (string) $item['product_id']);
                })
                ->first();

            if (!$product && !empty($item['product_name'])) {
                $product = Product::where('store_id', $storeId)->where('name', $item['product_name'])->first();
            }
            if (!$product) {
                return response()->json([
                    'success' => false,
                    'error' => 'PRODUCT_NOT_FOUND',
                    'message' => "Line {$lineNumber}: product not found.",
                    'line' => $lineNumber,
                ], 422);
            }

            $batchNo = trim((string) ($item['batch_no'] ?? ''));
            $originalItem = $originalItems->first(
                fn ($oi) => (int) $oi->product_id === (int) $product->id
                    && ($batchNo === '' || (string) $oi->batch_no === $batchNo)
            ) ?: $originalItems->first(fn ($oi) => (int) $oi->product_id === (int) $product->id);

            $upp = max(1, (int) ($item['units_per_pack'] ?? $originalItem?->units_per_pack ?? 1));
            $baseUnits = round((float) $item['qty'] * $upp + (float) ($item['loose_qty'] ?? 0), 3);
            if ($baseUnits <= 0) {
                return response()->json([
                    'success' => false,
                    'error' => 'RETURN_QTY_REQUIRED',
                    'message' => "Line {$lineNumber}: enter a return quantity greater than zero.",
                    'line' => $lineNumber,
                ], 422);
            }

            $perUnitRate = $this->perUnitPurchaseRate($originalItem, $item);
            $gstPercent = (float) ($item['gst_percent'] ?? $originalItem?->gst_percent ?? $product->gst_percent ?? 0);

            $taxable = round($baseUnits * $perUnitRate, 2);
            $tax = round($taxable * $gstPercent / 100, 2);

            $resolved[] = [
                'product' => $product,
                'product_name' => $product->name,
                'batch_no' => $batchNo !== '' ? $batchNo : ($originalItem?->batch_no),
                'expiry_date' => $item['expiry_date'] ?? $originalItem?->expiry_date,
                'hsn_code' => $item['hsn_code'] ?? $originalItem?->hsn_code,
                'units' => $baseUnits,
                'purchase_rate' => $perUnitRate,
                'gst_percent' => $gstPercent,
                'taxable_amount' => $taxable,
                'tax_amount' => $tax,
                'total_amount' => round($taxable + $tax, 2),
            ];
        }

        $isInterState = (bool) $original->is_interstate;
        $totals = ['taxable' => 0.0, 'tax' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0, 'igst' => 0.0, 'total' => 0.0];
        foreach ($resolved as $line) {
            $tax = $line['tax_amount'];
            $totals['taxable'] += $line['taxable_amount'];
            $totals['tax'] += $tax;
            if ($isInterState) {
                $totals['igst'] += $tax;
            } else {
                $cgst = round($tax / 2, 2);
                $totals['cgst'] += $cgst;
                $totals['sgst'] += round($tax - $cgst, 2);
            }
            $totals['total'] += $line['total_amount'];
        }

        // A note that sends the whole bill back gives back its round off too, so the two agree.
        $posting = app(PurchasePostingService::class);
        $billedUnits = $originalItems->sum(fn ($oi) => $posting->baseUnits($oi));
        $returnedUnits = array_sum(array_column($resolved, 'units'));
        $roundOff = $billedUnits > 0 && abs($returnedUnits - $billedUnits) < 0.001 ? (float) $original->round_off : 0.0;
        $totals['total'] += $roundOff;

        $counter = \App\Http\Middleware\AuthenticateCounterProfile::counterFor($request);
        if ($counter && (int) $counter->store_id !== (int) $storeId) {
            $counter = null;
        }

        $userId = $request->user()?->id;
        $notes = trim('Return against ' . $original->invoice_number
            . (trim((string) ($validated['notes'] ?? '')) !== '' ? ' — ' . trim((string) $validated['notes']) : ''));

        $return = DB::transaction(function () use ($storeId, $original, $resolved, $totals, $isInterState, $counter, $userId, $notes, $externalId, $roundOff) {
            $posting = app(PurchasePostingService::class);

            $allocation = app(\App\Services\DocumentNumbering\NumberAllocator::class)->reserve(
                $storeId,
                'purchase_return',
                now()->toDateString(),
                ['document_table' => 'purchases']
            );

            $return = Purchase::create([
                'store_id' => $storeId,
                'external_id' => $externalId !== '' ? $externalId : null,
                'supplier_id' => $original->supplier_id,
                'supplier_name' => $original->supplier_name,
                'supplier_gstin' => $original->supplier_gstin,
                'document_number' => $allocation->number,
                'invoice_number' => $allocation->number,
                'supplier_invoice_no' => $original->supplier_invoice_no ?? $original->invoice_number,
                'counter_id' => $counter?->id,
                'counter_code' => $counter?->counter_code,
                'invoice_date' => now()->toDateString(),
                'module_key' => 'purchase_return',
                'subtotal' => round($totals['taxable'], 2),
                'tax_total' => round($totals['tax'], 2),
                'cgst_total' => round($totals['cgst'], 2),
                'sgst_total' => round($totals['sgst'], 2),
                'igst_total' => round($totals['igst'], 2),
                'cess_total' => 0,
                'is_interstate' => $isInterState,
                'is_rcm' => (bool) $original->is_rcm,
                'itc_eligibility' => $original->itc_eligibility ?? 'eligible',
                'place_of_supply' => $original->place_of_supply,
                'round_off' => round($roundOff, 2),
                'grand_total' => round($totals['total'], 2),
                'paid_amount' => 0,
                'status' => 'completed',
                'notes' => $notes,
            ]);

            app(\App\Services\DocumentNumbering\NumberAllocator::class)
                ->attach($allocation, 'purchases', (int) $return->id);

            $itemIdsByLine = [];
            foreach ($resolved as $idx => $line) {
                $item = PurchaseItem::create([
                    'purchase_id' => $return->id,
                    'product_id' => $line['product']->id,
                    'product_name' => $line['product_name'],
                    'batch_no' => $line['batch_no'],
                    'expiry_date' => $line['expiry_date'],
                    'hsn_code' => $line['hsn_code'],
                    // A return line moves units; it never re-reads packs (the sync path's rule).
                    'pack_qty' => $line['units'],
                    'units_per_pack' => 1,
                    'qty' => $line['units'],
                    'purchase_rate' => $line['purchase_rate'],
                    'effective_unit_cost' => $line['purchase_rate'],
                    'taxable_amount' => $line['taxable_amount'],
                    'gst_percent' => $line['gst_percent'],
                    'cgst_amount' => $isInterState ? 0 : round($line['tax_amount'] / 2, 2),
                    'sgst_amount' => $isInterState ? 0 : round($line['tax_amount'] - round($line['tax_amount'] / 2, 2), 2),
                    'igst_amount' => $isInterState ? $line['tax_amount'] : 0,
                    'cess_amount' => 0,
                    'tax_amount' => $line['tax_amount'],
                    'total_amount' => $line['total_amount'],
                ]);
                $itemIdsByLine[(string) $idx] = $item->id;
            }

            $posting->postReturn(
                $return,
                [],
                PurchaseItem::where('purchase_id', $return->id)->get(),
                0.0,
                null,
                $counter,
                $userId
            );

            // A debit note gives back its share of the original bill's charges (PUR-015).
            $reversal = app(\App\Services\Purchase\PurchaseChargeReversalService::class);
            $reversal->linkReturnLines($return, $storeId, $original);
            $engineCharges = $reversal->reversalCharges($return, $original);

            if ($engineCharges !== []) {
                $engineRows = PurchaseItem::where('purchase_id', $return->id)->get()
                    ->map(fn ($item) => [
                        'product_id' => $item->product_id,
                        'product_name' => $item->product_name,
                        'hsn_code' => $item->hsn_code,
                        'qty' => (float) $item->qty,
                        'loose_qty' => 0,
                        'units_per_pack' => 1,
                        'purchase_rate' => (float) $item->purchase_rate,
                        'gst_percent' => (float) $item->gst_percent,
                    ])
                    ->all();

                $chargeService = app(\App\Services\Purchase\PurchaseChargeService::class);
                $engineLines = $chargeService->engineLines($engineRows);
                $calc = \App\Services\Tax\TaxEngine::calculateDocumentTaxes([
                    'store_state' => $store?->state_code ?: '32',
                    'customer_gstin' => $original->supplier_gstin,
                    'place_of_supply' => $original->place_of_supply,
                    'default_tax_mode' => 'exclusive',
                    'lines' => $engineLines,
                    'bill_discount' => ['type' => 'amount', 'value' => 0],
                    'charges' => $engineCharges,
                    'separately_paid_in_payable' => $chargeService->separatelyPaidInPayable($storeId),
                    'auto_round_off' => false,
                ]);

                $chargeService->post($return, $engineCharges, $engineLines, $calc, $itemIdsByLine, $userId, 'ret-' . $return->id);
            }

            $reversal->recordReversals($original);

            $posting->stampBillKey($return);

            AuditLog::log(
                'purchase_return_posted',
                'Purchase',
                (string) $return->id,
                null,
                [
                    'status' => $return->status,
                    'grand_total' => (float) $return->grand_total,
                    'document_number' => $return->document_number,
                    'original_invoice_number' => $original->invoice_number,
                    'counter_code' => $return->counter_code,
                ],
                $storeId,
                $userId
            );

            return $return;
        });

        // IST-014: returning converted goods asks the sending store to take them back.
        app(\App\Services\Trading\InterStoreDocumentService::class)->propagatePurchaseReturn($return, $original, $userId);

        return response()->json([
            'success' => true,
            'return_number' => $return->invoice_number,
            'purchase_return' => $return->load('items'),
        ], 201);
    }

    /** The inward bill a debit note is written against, by id, external id or number. */
    private function resolveReturnedPurchase(int $storeId, array $validated): ?Purchase
    {
        $base = fn () => Purchase::where('store_id', $storeId)
            ->whereNotIn('module_key', PurchasePostingService::RETURN_MODULES);

        $id = $validated['original_purchase_id'] ?? null;
        if ($id !== null && $id !== '') {
            $found = $base()->where(function ($q) use ($id) {
                $q->where('id', $id)->orWhere('external_id', (string) $id);
            })->first();
            if ($found) {
                return $found;
            }
        }

        $number = trim((string) ($validated['original_purchase_number'] ?? ''));
        if ($number !== '') {
            return $base()->where(function ($q) use ($number) {
                $q->where('invoice_number', $number)
                  ->orWhere('supplier_invoice_no', $number)
                  ->orWhere('document_number', $number);
            })->first();
        }

        return null;
    }

    /**
     * The price per single unit the supplier charged on the original line. A return is
     * valued at what was paid, never at today's rate.
     */
    private function perUnitPurchaseRate(?PurchaseItem $originalItem, array $line): float
    {
        if (isset($line['purchase_rate']) && (float) $line['purchase_rate'] > 0) {
            return (float) $line['purchase_rate'];
        }

        if (!$originalItem) {
            return 0.0;
        }

        $originalUpp = max(1, (int) ($originalItem->units_per_pack ?: 1));

        // The original line's rate is per pack; a unit is that over the pack size.
        return round((float) $originalItem->purchase_rate / $originalUpp, 4);
    }

    /**
     * Purchase Orders.
     */
    public function purchaseOrders(Request $request): JsonResponse
    {
        $storeId = $request->get('active_store_id');
        $query = Purchase::with(['items', 'supplier', 'store:id,name,code'])
            ->whereIn('module_key', ['purchase_order', 'order'])
            ->when($storeId, fn($q) => $q->where('store_id', $storeId));

        if ($search = $request->query('search')) {
            $query->where(function ($q) use ($search) {
                $q->where('invoice_number', 'like', "%{$search}%")
                  ->orWhere('supplier_name', 'like', "%{$search}%");
            });
        }

        $query->orderBy('invoice_date', 'desc')->orderBy('id', 'desc');

        if ($request->query('export') === 'true') {
            return response()->json(['data' => $query->get()]);
        }

        $perPage = min((int) $request->query('per_page', 25), 500);
        return response()->json($query->paginate($perPage));
    }

    public function storePurchaseOrder(Request $request): JsonResponse
    {
        return $this->savePurchaseOrder($request);
    }

    public function updatePurchaseOrder(Request $request, int $id): JsonResponse
    {
        $order = Purchase::whereIn('module_key', ['purchase_order', 'order'])->find($id);
        if (!$order) {
            return response()->json(['message' => 'Purchase order not found.'], 404);
        }

        return $this->savePurchaseOrder($request, $order);
    }

    public function destroyPurchaseOrder(Request $request, int $id): JsonResponse
    {
        $order = Purchase::whereIn('module_key', ['purchase_order', 'order'])->find($id);
        if (!$order) {
            return response()->json(['message' => 'Purchase order not found.'], 404);
        }

        $this->assertStoreAccess($request, (int) $order->store_id);

        if (in_array($order->status, ['completed', 'received'], true)) {
            return response()->json(['message' => 'Received purchase orders cannot be deleted.'], 422);
        }

        $snapshot = $order->only(['invoice_number', 'supplier_name', 'grand_total', 'status']);
        $storeId = (int) $order->store_id;
        PurchaseItem::where('purchase_id', $order->id)->delete();
        $order->delete();

        AuditLog::log('delete_purchase_order', 'Purchase', (string) $id, $snapshot, null, $storeId, $request->user()?->id);

        return response()->json(['success' => true, 'message' => 'Purchase order deleted.']);
    }

    public function receivePurchaseOrder(Request $request, int $id): JsonResponse
    {
        $order = Purchase::with('items')->whereIn('module_key', ['purchase_order', 'order'])->find($id);
        if (!$order) {
            return response()->json(['message' => 'Purchase order not found.'], 404);
        }

        $this->assertStoreAccess($request, (int) $order->store_id);

        if (in_array($order->status, ['completed', 'received', 'cancelled'], true)) {
            return response()->json(['message' => "A {$order->status} purchase order cannot be received."], 422);
        }

        $validated = $request->validate([
            'supplier_invoice_no' => 'nullable|string|max:50',
            'invoice_date' => 'nullable|date',
            'notes' => 'nullable|string|max:1000',
        ]);

        $pending = $order->items->filter(fn ($item) => (float) $item->qty - (float) $item->received_qty > 0);
        if ($pending->isEmpty()) {
            return response()->json(['message' => 'All quantities on this purchase order have already been received.'], 422);
        }

        DB::beginTransaction();
        try {
            // DOC-001: a receipt is an inward bill in the book, so its own number comes
            // from the store's purchase_bill series; the supplier's stays separate.
            $allocation = app(\App\Services\DocumentNumbering\NumberAllocator::class)->reserve(
                (int) $order->store_id,
                'purchase_bill',
                now()->toDateString(),
                ['document_table' => 'purchases']
            );
            $goodsReceiptNumber = $allocation->number;
            $posting = app(PurchasePostingService::class);

            // A receipt against an order is still a supplier bill, so the same bill number
            // cannot be received twice for that supplier (PUR-06).
            $posting->assertUniqueBill(
                (int) $order->store_id,
                'purchase',
                $order->supplier_id ? (int) $order->supplier_id : null,
                $order->supplier_name,
                $validated['supplier_invoice_no'] ?? $goodsReceiptNumber,
            );

            $purchase = Purchase::create([
                'store_id' => $order->store_id,
                'supplier_id' => $order->supplier_id,
                'supplier_name' => $order->supplier_name,
                'supplier_gstin' => $order->supplier_gstin,
                'invoice_number' => $validated['supplier_invoice_no'] ?? $goodsReceiptNumber,
                'document_number' => $goodsReceiptNumber,
                'supplier_invoice_no' => $validated['supplier_invoice_no'] ?? null,
                'invoice_date' => $validated['invoice_date'] ?? now()->toDateString(),
                'module_key' => 'purchase',
                'subtotal' => $order->subtotal,
                'tax_total' => $order->tax_total,
                'cgst_total' => $order->cgst_total,
                'sgst_total' => $order->sgst_total,
                'igst_total' => $order->igst_total,
                'cess_total' => $order->cess_total,
                'is_interstate' => $order->is_interstate,
                'is_rcm' => $order->is_rcm,
                'itc_eligibility' => $order->itc_eligibility,
                'place_of_supply' => $order->place_of_supply,
                'grand_total' => $order->grand_total,
                'paid_amount' => 0,
                'status' => 'received',
                'source_order_id' => $order->id,
                'notes' => $validated['notes'] ?? "Goods receipt against {$order->invoice_number}",
            ]);

            app(\App\Services\DocumentNumbering\NumberAllocator::class)
                ->attach($allocation, 'purchases', (int) $purchase->id);

            foreach ($pending as $item) {
                $qty = round((float) $item->qty - (float) $item->received_qty, 2);

                PurchaseItem::create([
                    'purchase_id' => $purchase->id,
                    'product_id' => $item->product_id,
                    'product_name' => $item->product_name,
                    'hsn_code' => $item->hsn_code,
                    'batch_no' => $item->batch_no ?? '',
                    'expiry_date' => $item->expiry_date,
                    'qty' => $qty,
                    'pack_qty' => $qty,
                    // An order counts packs; the shelf counts what is inside them.
                    'units_per_pack' => max(1, (int) (Product::find($item->product_id)?->units_per_pack ?: 1)),
                    'received_qty' => $qty,
                    'purchase_rate' => $item->purchase_rate,
                    'mrp' => $item->mrp,
                    'gst_percent' => $item->gst_percent,
                    'taxable_amount' => $item->taxable_amount,
                    'tax_amount' => $item->tax_amount,
                    'total_amount' => $item->total_amount,
                ]);

                $item->update(['received_qty' => (float) $item->received_qty + $qty]);
            }

            // Receiving an order is the moment its goods become the store's stock and its
            // value becomes the supplier's debt — the one posting path does both (PUR-05).
            $posting->postInward(
                $purchase,
                [],
                PurchaseItem::where('purchase_id', $purchase->id)->get(),
                0.0,
                null,
                null,
                $request->user()?->id
            );
            $posting->stampBillKey($purchase);

            $previousStatus = $order->status;
            $order->update([
                'status' => 'completed',
                'version' => (int) $order->version + 1,
                'notes' => trim(($order->notes ?? '') . " | Received via {$purchase->invoice_number}"),
            ]);

            AuditLog::log(
                'receive_purchase_order',
                'Purchase',
                (string) $order->id,
                ['status' => $previousStatus],
                ['status' => 'completed', 'purchase_id' => $purchase->id, 'invoice_number' => $purchase->invoice_number],
                (int) $order->store_id,
                $request->user()?->id
            );

            DB::commit();

            return response()->json([
                'success' => true,
                'message' => 'Goods receipt recorded and purchase order completed.',
                'purchase' => $purchase->fresh()->load('items'),
                'purchase_order' => $order->fresh()->load('items'),
            ], 201);
        } catch (ValidationException $e) {
            DB::rollBack();

            return response()->json([
                'message' => $e->validator->errors()->first(),
                'errors' => $e->errors(),
            ], 422);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['message' => 'Goods receipt failed: ' . $e->getMessage()], 500);
        }
    }

    private function savePurchaseOrder(Request $request, ?Purchase $order = null): JsonResponse
    {
        $validated = $request->validate([
            'module_key' => 'nullable|in:po,pr,purchase_order,order',
            'supplier_id' => 'nullable|integer|exists:parties,id',
            'supplier_name' => 'required|string|max:190',
            'supplier_gstin' => 'nullable|string|max:20',
            'po_number' => 'nullable|string|max:50',
            'invoice_date' => 'required|date',
            'expected_delivery_date' => 'nullable|date',
            'notes' => 'nullable|string|max:1000',
            'status' => 'nullable|in:draft,pending',
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'nullable',
            'items.*.product_name' => 'required|string|max:190',
            'items.*.hsn_code' => 'nullable|string|max:20',
            'items.*.qty' => 'required|numeric|min:0.01',
            'items.*.purchase_rate' => 'required|numeric|min:0',
            'items.*.gst_percent' => 'nullable|numeric|min:0|max:50',
        ]);

        if ($order && in_array($order->status, ['completed', 'received', 'cancelled'], true)) {
            return response()->json(['message' => "A {$order->status} purchase order cannot be edited."], 422);
        }

        $storeId = $order
            ? (int) $order->store_id
            : $this->resolveTransactionStoreId($request);

        $this->assertStoreAccess($request, $storeId);

        $rawModule = $validated['module_key'] ?? ($order?->module_key ?? 'purchase_order');
        $moduleKey = in_array($rawModule, ['pr', 'order'], true) ? 'order' : 'purchase_order';

        $lines = [];
        $subtotal = 0.0;
        $taxTotal = 0.0;
        foreach ($validated['items'] as $raw) {
            $qty = (float) $raw['qty'];
            $rate = (float) $raw['purchase_rate'];
            $gst = (float) ($raw['gst_percent'] ?? 0);
            $taxable = round($qty * $rate, 2);
            $tax = round($taxable * $gst / 100, 2);
            $subtotal += $taxable;
            $taxTotal += $tax;

            $lines[] = [
                'product_id' => is_numeric($raw['product_id'] ?? null) ? (int) $raw['product_id'] : null,
                'product_name' => $raw['product_name'],
                'hsn_code' => $raw['hsn_code'] ?? null,
                'batch_no' => '',
                'qty' => $qty,
                'received_qty' => 0,
                'purchase_rate' => $rate,
                'mrp' => 0,
                'gst_percent' => $gst,
                'taxable_amount' => $taxable,
                'tax_amount' => $tax,
                'total_amount' => round($taxable + $tax, 2),
            ];
        }

        $data = [
            'store_id' => $storeId,
            'supplier_id' => $validated['supplier_id'] ?? $order?->supplier_id,
            'supplier_name' => $validated['supplier_name'],
            'supplier_gstin' => $validated['supplier_gstin'] ?? null,
            'invoice_date' => $validated['invoice_date'],
            'expected_delivery_date' => $validated['expected_delivery_date'] ?? null,
            'module_key' => $moduleKey,
            'subtotal' => round($subtotal, 2),
            'tax_total' => round($taxTotal, 2),
            'grand_total' => round($subtotal + $taxTotal, 2),
            'status' => $validated['status'] ?? ($order?->status ?? 'pending'),
            'notes' => $validated['notes'] ?? null,
        ];

        DB::beginTransaction();
        try {
            if ($order) {
                $data['version'] = (int) $order->version + 1;
                $order->update($data);
                PurchaseItem::where('purchase_id', $order->id)->delete();
                $target = $order;
                $action = 'update_purchase_order';
            } else {
                // DOC-001 / DOC-002: the store's PO (or requisition) series,
                // drawn inside this transaction; a typed number is never kept.
                $allocator = app(\App\Services\DocumentNumbering\NumberAllocator::class);
                $allocation = $allocator->reserve(
                    $storeId,
                    $moduleKey === 'order'
                        ? \App\Services\DocumentNumbering\DocumentTypes::PURCHASE_REQUISITION
                        : \App\Services\DocumentNumbering\DocumentTypes::PURCHASE_ORDER,
                    now()->toDateString(),
                    ['document_table' => 'purchases', 'actor_id' => $request->user()?->id]
                );
                $data['invoice_number'] = $allocation->number;
                $target = Purchase::create($data);
                $allocator->attach($allocation, 'purchases', (int) $target->id);
                $action = 'create_purchase_order';
            }

            foreach ($lines as $line) {
                PurchaseItem::create(array_merge($line, ['purchase_id' => $target->id]));
            }

            AuditLog::log(
                $action,
                'Purchase',
                (string) $target->id,
                null,
                ['po_number' => $target->invoice_number, 'supplier' => $target->supplier_name, 'grand_total' => $target->grand_total],
                $storeId,
                $request->user()?->id
            );

            DB::commit();
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['message' => 'Failed to save purchase order: ' . $e->getMessage()], 500);
        }

        return response()->json([
            'success' => true,
            'message' => $order ? 'Purchase order updated.' : 'Purchase order created.',
            'purchase_order' => $target->fresh()->load('items', 'supplier'),
        ], $order ? 200 : 201);
    }

    /**
     * Held Bills list and details.
     */
    public function heldBills(Request $request): JsonResponse
    {
        $storeId = $request->get('active_store_id');
        $query = HeldBill::query()
            ->when($storeId, fn($q) => $q->where('store_id', $storeId));

        if ($search = $request->query('search')) {
            $query->where(function ($q) use ($search) {
                $q->where('id', 'like', "%{$search}%")
                  ->orWhere('customer_name', 'like', "%{$search}%")
                  ->orWhere('held_by_counter_name', 'like', "%{$search}%")
                  ->orWhere('held_by_user_name', 'like', "%{$search}%");
            });
        }

        if ($status = $request->query('status')) {
            $query->where('status', $status);
        }

        $query->orderBy('held_at', 'desc')->orderBy('id', 'desc');

        $perPage = min((int) $request->query('per_page', 25), 500);
        return response()->json($query->paginate($perPage));
    }

    public function showHeldBill(string $id): JsonResponse
    {
        $bill = HeldBill::findOrFail($id);
        return response()->json($bill);
    }

    /**
     * Counter shifts & day close.
     */
    public function shifts(Request $request): JsonResponse
    {
        $storeId = $request->get('active_store_id');
        $query = CounterShift::with([
            'counter:id,counter_code,device_name',
            'openedBy:id,name',
            'closedBy:id,name',
            'store:id,name',
        ])
        ->when($storeId, fn($q) => $q->where('store_id', $storeId));

        if ($status = $request->query('status')) {
            $query->where('status', $status);
        }

        if ($counterId = $request->query('counter_id')) {
            $query->where('counter_id', $counterId);
        }

        $query->orderBy('opened_at', 'desc')->orderBy('id', 'desc');

        $perPage = min((int) $request->query('per_page', 25), 500);
        return response()->json($query->paginate($perPage));
    }

    /**
     * Stock adjustments, transfers, expenses, customer payments.
     */
    public function stockAdjustments(Request $request): JsonResponse
    {
        $storeId = $request->get('active_store_id');
        $query = StockAdjustment::with(['product', 'user:id,name'])
            ->when($storeId, fn($q) => $q->where('store_id', $storeId))
            ->orderBy('id', 'desc');

        return response()->json($query->paginate(20));
    }

    public function stockTransfers(Request $request): JsonResponse
    {
        $storeId = $request->get('active_store_id');
        $query = StockTransfer::with(['fromStore:id,name', 'toStore:id,name', 'items.product', 'creator:id,name'])
            ->when($storeId, fn($q) => $q->where(fn($sub) => $sub->where('from_store_id', $storeId)->orWhere('to_store_id', $storeId)))
            ->orderBy('id', 'desc');

        return response()->json($query->paginate(20));
    }

    public function expenses(Request $request): JsonResponse
    {
        $storeId = $request->get('active_store_id');
        $query = Expense::with('creator:id,name')
            ->when($storeId, fn($q) => $q->where('store_id', $storeId))
            ->when($request->query('start_date'), fn($q, $date) => $q->whereDate('expense_date', '>=', $date))
            ->when($request->query('end_date'), fn($q, $date) => $q->whereDate('expense_date', '<=', $date))
            ->when($request->query('payment_mode'), fn($q, $mode) => $q->where('payment_mode', $mode))
            ->when($request->query('search'), function ($q, $search) {
                $q->where(function ($sub) use ($search) {
                    $sub->where('expense_head', 'like', "%{$search}%")
                        ->orWhere('reference_no', 'like', "%{$search}%")
                        ->orWhere('notes', 'like', "%{$search}%");
                });
            })
            ->orderByDesc('expense_date')
            ->orderByDesc('id');

        $perPage = (int) $request->query('per_page', 50);

        return response()->json($query->paginate($perPage ?: 50));
    }

    public function storeExpense(Request $request): JsonResponse
    {
        $validated = $this->validateExpense($request);
        $user = $request->user();

        $storeId = isset($validated['store_id']) && $validated['store_id'] !== null
            ? (int) $validated['store_id']
            : (int) $request->get('active_store_id');

        if (!$storeId) {
            return response()->json([
                'message' => 'Select a store before recording an expense.',
            ], 422);
        }

        if (!$user || !$user->canAccessStore($storeId)) {
            abort(403, 'You do not have access to the selected store.');
        }

        // DOC-001 / DOC-002: the panel and the till draw from one expense series,
        // inside the transaction that files the expense.
        $expense = DB::transaction(function () use ($storeId, $validated, $user) {
            $allocator = app(\App\Services\DocumentNumbering\NumberAllocator::class);
            $allocation = $allocator->reserve(
                $storeId,
                \App\Services\DocumentNumbering\DocumentTypes::EXPENSE,
                now()->toDateString(),
                ['document_table' => 'expenses', 'actor_id' => $user->id]
            );

            $expense = Expense::create([
                'store_id' => $storeId,
                'expense_number' => $allocation->number,
                'expense_head' => $validated['expense_head'],
                'amount' => $validated['amount'],
                'payment_mode' => $validated['payment_mode'] ?? 'Cash',
                'reference_no' => $validated['reference_no'] ?? null,
                'notes' => $validated['notes'] ?? null,
                'expense_date' => $validated['expense_date'],
                'created_by' => $user->id,
            ]);

            $allocator->attach($allocation, 'expenses', (int) $expense->id);

            return $expense;
        });

        AuditLog::log(
            'record_expense',
            'Expense',
            (string) $expense->id,
            null,
            ['expense_head' => $expense->expense_head, 'amount' => $expense->amount, 'payment_mode' => $expense->payment_mode],
            $storeId,
            $user->id
        );

        return response()->json([
            'success' => true,
            'message' => 'Expense recorded.',
            'expense' => $expense->load('creator:id,name'),
        ], 201);
    }

    public function updateExpense(Request $request, int $id): JsonResponse
    {
        $expense = Expense::find($id);
        if (!$expense) {
            abort(404, 'Expense not found.');
        }

        $user = $request->user();
        if (!$user || !$user->canAccessStore((int) $expense->store_id)) {
            abort(403, 'You do not have access to this expense.');
        }

        $validated = $this->validateExpense($request);
        unset($validated['store_id']);

        $previous = $expense->only(['expense_head', 'amount', 'payment_mode', 'expense_date']);
        $expense->update($validated);

        AuditLog::log(
            'update_expense',
            'Expense',
            (string) $expense->id,
            $previous,
            $expense->only(['expense_head', 'amount', 'payment_mode', 'expense_date']),
            (int) $expense->store_id,
            $user->id
        );

        return response()->json([
            'success' => true,
            'message' => 'Expense updated.',
            'expense' => $expense->fresh()->load('creator:id,name'),
        ]);
    }

    public function destroyExpense(Request $request, int $id): JsonResponse
    {
        $expense = Expense::find($id);
        if (!$expense) {
            abort(404, 'Expense not found.');
        }

        $user = $request->user();
        if (!$user || !$user->canAccessStore((int) $expense->store_id)) {
            abort(403, 'You do not have access to this expense.');
        }

        $storeId = (int) $expense->store_id;
        $snapshot = $expense->only(['expense_number', 'expense_head', 'amount', 'expense_date']);
        $expense->delete();

        AuditLog::log(
            'delete_expense',
            'Expense',
            (string) $id,
            $snapshot,
            null,
            $storeId,
            $user->id
        );

        return response()->json(['success' => true, 'message' => 'Expense deleted.']);
    }

    private function validateExpense(Request $request): array
    {
        return $request->validate([
            'expense_head' => 'required|string|max:100',
            'amount' => 'required|numeric|min:0.01',
            'payment_mode' => 'nullable|string|max:30',
            'reference_no' => 'nullable|string|max:50',
            'notes' => 'nullable|string|max:1000',
            'expense_date' => 'required|date|before_or_equal:' . now('Asia/Kolkata')->toDateString(),
            'store_id' => 'sometimes|nullable|integer|exists:stores,id',
        ]);
    }

    public function customerPayments(Request $request): JsonResponse
    {
        $storeId = $request->get('active_store_id');
        $query = CustomerPayment::with(['customer:id,name,phone', 'creator:id,name'])
            ->when($storeId, fn($q) => $q->where('store_id', $storeId))
            ->orderBy('payment_date', 'desc');

        return response()->json($query->paginate(20));
    }

    public function storeCustomerPayment(Request $request): JsonResponse
    {
        // G1-SEC: the receipt is filed to the store the caller is authorised for,
        // never to whichever id the body names.
        $storeId = \App\Support\RequestTenant::requireStoreId($request);
        $validated = $request->validate([
            'store_id' => 'nullable|integer',
            'customer_id' => 'required|exists:parties,id',
            'amount' => 'required|numeric|min:0.01',
            'payment_mode' => 'required|string|max:50',
            'reference_no' => 'nullable|string|max:100',
            'notes' => 'nullable|string|max:500',
            'payment_date' => 'nullable|date',
            'allocations' => 'nullable|array',
            'allocations.*.invoice_id' => 'nullable|integer',
            'allocations.*.amount' => 'nullable|numeric|min:0.01',
        ]);
        $validated['store_id'] = $storeId;

        $validated['payment_date'] = $validated['payment_date'] ?? now()->toDateString();
        $validated['created_by'] = $request->user() ? $request->user()->id : null;
        $allocations = $validated['allocations'] ?? null;
        unset($validated['allocations']);

        DB::beginTransaction();
        try {
            $customer = Party::where('store_id', $validated['store_id'])
                ->findOrFail($validated['customer_id']);
            // DOC-001: a receipt is a numbered document in the book's receipt series.
            $allocation = app(\App\Services\DocumentNumbering\NumberAllocator::class)->reserve(
                $storeId,
                'customer_receipt',
                now()->toDateString(),
                ['document_table' => 'customer_payments']
            );
            $validated['document_number'] = $allocation->number;
            $payment = CustomerPayment::create($validated);
            app(\App\Services\DocumentNumbering\NumberAllocator::class)
                ->attach($allocation, 'customer_payments', (int) $payment->id);
            $allocationResult = app(PaymentAllocationService::class)->allocateCustomerPayment(
                (int) $payment->id,
                (int) $validated['store_id'],
                (int) $customer->id,
                (float) $validated['amount'],
                $allocations
            );
            $oldBalance = $customer->current_balance;
            $customer->decrement('current_balance', $validated['amount']);

            AuditLog::log(
                'record_customer_payment',
                'CustomerPayment',
                (string)$payment->id,
                ['current_balance' => $oldBalance],
                ['amount' => $validated['amount'], 'new_balance' => $customer->current_balance],
                $validated['store_id']
            );

            DB::commit();

            // IST-021: a receipt from a linked store is that store's payment too — ask it to confirm.
            app(\App\Services\Trading\InterStoreDocumentService::class)->noticePayment(
                (int) $validated['store_id'],
                $customer,
                (float) $validated['amount'],
                (string) ($validated['payment_mode'] ?? $validated['mode'] ?? 'payment'),
                (string) $payment->document_number,
                $request->user()?->id
            );

            // ONL-004: the ledger points at the receipt it numbered, so a status read
            // after a lost answer finds the document. The till's mirror reads the
            // settled balance and the bills this money actually reached off this answer.
            $request->attributes->set('written_document', [
                'document_table' => 'customer_payments',
                'document_id' => (int) $payment->id,
                'document_number' => (string) $payment->document_number,
            ]);
            $payment->setAttribute('new_balance', (float) $customer->current_balance);
            $payment->setAttribute('allocations', $allocationResult['allocations']);
            $payment->setAttribute('unallocated_amount', $allocationResult['unallocated']);

            app(WebhookOutboxService::class)->enqueue(
                'payment.received',
                [
                    'id' => $payment->id,
                    'customer_id' => $payment->customer_id,
                    'customer_name' => $customer->name,
                    'amount' => (float) $payment->amount,
                    'payment_mode' => $payment->payment_mode,
                    'reference_no' => $payment->reference_no,
                    'payment_date' => optional($payment->payment_date)->toDateString(),
                    'new_balance' => (float) $customer->current_balance,
                ],
                (int) $validated['store_id'],
                'customer_payment',
                (string) $payment->id
            );

            return response()->json([
                'success' => true,
                'payment' => $payment->load(['customer:id,name,phone', 'creator:id,name']),
                'new_balance' => $customer->current_balance,
                'allocations' => $allocationResult['allocations'],
                'allocated_amount' => $allocationResult['allocated'],
                'unallocated_amount' => $allocationResult['unallocated'],
            ], 201);
        } catch (\DomainException $e) {
            DB::rollBack();
            return response()->json(['message' => $e->getMessage()], 422);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['message' => 'Failed to record customer payment: ' . $e->getMessage()], 500);
        }
    }

    /**
     * Supplier payments and receipts.
     */
    public function supplierPayments(Request $request): JsonResponse
    {
        $storeId = $request->get('active_store_id');
        $query = SupplierPayment::with(['supplier:id,name,phone,gstin', 'creator:id,name'])
            ->when($storeId, fn($q) => $q->where('store_id', $storeId));

        if ($supplierId = $request->query('supplier_id')) {
            $query->where('supplier_id', $supplierId);
        }

        if ($startDate = $request->query('start_date')) {
            $query->whereDate('payment_date', '>=', $startDate);
        }
        if ($endDate = $request->query('end_date')) {
            $query->whereDate('payment_date', '<=', $endDate);
        }

        $query->orderBy('payment_date', 'desc')->orderBy('id', 'desc');

        return response()->json($query->paginate(25));
    }

    public function storeSupplierPayment(Request $request): JsonResponse
    {
        // G1-SEC: the payment is filed to the store the caller is authorised for.
        $storeId = \App\Support\RequestTenant::requireStoreId($request);
        $validated = $request->validate([
            'store_id' => 'nullable|integer',
            'supplier_id' => 'required|exists:parties,id',
            'amount' => 'required|numeric|min:0.01',
            'payment_mode' => 'required|string|max:50',
            'reference_no' => 'nullable|string|max:100',
            'notes' => 'nullable|string|max:500',
            'payment_date' => 'nullable|date',
            'allocations' => 'nullable|array',
            'allocations.*.purchase_id' => 'nullable|integer',
            'allocations.*.amount' => 'nullable|numeric|min:0.01',
        ]);
        $validated['store_id'] = $storeId;

        $validated['payment_date'] = $validated['payment_date'] ?? now()->toDateString();
        $validated['created_by'] = $request->user() ? $request->user()->id : null;
        $allocations = $validated['allocations'] ?? null;
        unset($validated['allocations']);

        DB::beginTransaction();
        try {
            $supplier = Party::where('store_id', $validated['store_id'])
                ->findOrFail($validated['supplier_id']);
            // DOC-001: an outgoing payment is a numbered document in its own series.
            $allocation = app(\App\Services\DocumentNumbering\NumberAllocator::class)->reserve(
                $storeId,
                'supplier_payment',
                now()->toDateString(),
                ['document_table' => 'supplier_payments']
            );
            $validated['document_number'] = $allocation->number;
            $payment = SupplierPayment::create($validated);
            app(\App\Services\DocumentNumbering\NumberAllocator::class)
                ->attach($allocation, 'supplier_payments', (int) $payment->id);
            $allocationResult = app(PaymentAllocationService::class)->allocateSupplierPayment(
                (int) $payment->id,
                (int) $validated['store_id'],
                (int) $supplier->id,
                (float) $validated['amount'],
                $allocations
            );
            $oldBalance = $supplier->current_balance;
            $supplier->decrement('current_balance', $validated['amount']);

            AuditLog::log(
                'record_supplier_payment',
                'SupplierPayment',
                (string)$payment->id,
                ['current_balance' => $oldBalance],
                ['amount' => $validated['amount'], 'new_balance' => $supplier->current_balance],
                $validated['store_id']
            );

            DB::commit();

            // IST-021: a payment to a linked store is that store's receipt too — ask it to confirm.
            app(\App\Services\Trading\InterStoreDocumentService::class)->noticePayment(
                (int) $validated['store_id'],
                $supplier,
                (float) $validated['amount'],
                (string) ($validated['payment_mode'] ?? $validated['mode'] ?? 'payment'),
                (string) $payment->document_number,
                $request->user()?->id
            );

            // ONL-004: name the payment the key filed, and carry the settled balance
            // and allocations so the till mirrors what the server actually applied.
            $request->attributes->set('written_document', [
                'document_table' => 'supplier_payments',
                'document_id' => (int) $payment->id,
                'document_number' => (string) $payment->document_number,
            ]);
            $payment->setAttribute('new_balance', (float) $supplier->current_balance);
            $payment->setAttribute('allocations', $allocationResult['allocations']);
            $payment->setAttribute('unallocated_amount', $allocationResult['unallocated']);

            return response()->json([
                'success' => true,
                'payment' => $payment->load(['supplier:id,name,phone,gstin', 'creator:id,name']),
                'new_balance' => $supplier->current_balance,
                'allocations' => $allocationResult['allocations'],
                'allocated_amount' => $allocationResult['allocated'],
                'unallocated_amount' => $allocationResult['unallocated'],
            ], 201);
        } catch (\DomainException $e) {
            DB::rollBack();
            return response()->json(['message' => $e->getMessage()], 422);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['message' => 'Failed to record supplier payment: ' . $e->getMessage()], 500);
        }
    }

    /**
     * PAY-05: the documents a receipt is allowed to settle, oldest debt first —
     * the same list the allocation service walks when nobody names the bills.
     */
    public function outstandingDocuments(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'store_id' => 'required|integer',
            'party_type' => 'required|string|in:customer,supplier',
            'party_id' => 'required|integer',
        ]);

        $storeId = (int) $validated['store_id'];
        $partyId = (int) $validated['party_id'];
        $epsilon = PaymentAllocationService::EPSILON;

        if ($validated['party_type'] === 'customer') {
            $documents = Invoice::where('store_id', $storeId)
                ->where('customer_id', $partyId)
                ->where('module_key', 'invoice')
                ->where('status', '!=', 'cancelled')
                ->whereRaw('paid_amount < grand_total - ?', [$epsilon])
                ->orderBy('invoice_date')
                ->orderBy('id')
                ->get()
                ->map(fn (Invoice $invoice) => [
                    'document_type' => 'invoice',
                    'document_id' => (int) $invoice->id,
                    'document_number' => $invoice->invoice_number,
                    'document_date' => optional($invoice->invoice_date)->toDateString(),
                    'grand_total' => (float) $invoice->grand_total,
                    'paid_amount' => (float) $invoice->paid_amount,
                    'outstanding' => round(max(0, (float) $invoice->grand_total - (float) $invoice->paid_amount), 2),
                ]);

            return response()->json(['data' => $documents]);
        }

        $documents = Purchase::where('store_id', $storeId)
            ->where('supplier_id', $partyId)
            ->where('status', '!=', 'cancelled')
            ->whereRaw('paid_amount < grand_total - ?', [$epsilon])
            ->where(function ($q) {
                $q->whereNull('module_key')->orWhereNotIn('module_key', [
                    'purchase_order', 'order', 'purchase_return', 'debit_note',
                ]);
            })
            ->orderBy('invoice_date')
            ->orderBy('id')
            ->get()
            ->map(fn (Purchase $purchase) => [
                'document_type' => 'purchase',
                'document_id' => (int) $purchase->id,
                'document_number' => $purchase->invoice_number ?: $purchase->document_number,
                'document_date' => optional($purchase->invoice_date)->toDateString(),
                'grand_total' => (float) $purchase->grand_total,
                'paid_amount' => (float) $purchase->paid_amount,
                'outstanding' => round(max(0, (float) $purchase->grand_total - (float) $purchase->paid_amount), 2),
            ]);

        return response()->json(['data' => $documents]);
    }

    /**
     * Customer Ledger statement.
     */
    public function customerLedger(Request $request, string $id): JsonResponse
    {
        $customer = Party::findOrFail($id);

        $invoices = Invoice::where('customer_id', $customer->id)
            ->where('status', '!=', 'cancelled')
            ->select('id', 'invoice_number as doc_number', 'invoice_date as doc_date', 'module_key', 'grand_total', 'paid_amount', 'payment_mode')
            ->get();

        $payments = CustomerPayment::where('customer_id', $customer->id)
            ->select('id', 'reference_no as doc_number', 'payment_date as doc_date', 'amount', 'payment_mode', 'notes')
            ->get();

        $rows = [];
        foreach ($invoices as $inv) {
            $isReturn = in_array($inv->module_key, ['credit_note', 'sales_return']);
            $rows[] = [
                'type' => $isReturn ? 'Sales Return' : ($inv->module_key === 'quotation' ? 'Quotation' : 'Invoice'),
                'doc_number' => $inv->doc_number,
                'doc_date' => (string)$inv->doc_date,
                'debit' => $isReturn ? 0 : (float)$inv->grand_total,
                'credit' => $isReturn ? (float)$inv->grand_total : 0,
                'payment_mode' => $inv->payment_mode,
            ];
        }

        foreach ($payments as $pay) {
            $rows[] = [
                'type' => 'Payment Receipt',
                'doc_number' => $pay->doc_number ?: ('REC-' . $pay->id),
                'doc_date' => (string)$pay->doc_date,
                'debit' => 0,
                'credit' => (float)$pay->amount,
                'payment_mode' => $pay->payment_mode,
                'notes' => $pay->notes,
            ];
        }

        usort($rows, fn($a, $b) => strcmp($a['doc_date'], $b['doc_date']));

        $runningBalance = (float)$customer->opening_balance;
        foreach ($rows as &$r) {
            $runningBalance += ($r['debit'] - $r['credit']);
            $r['running_balance'] = round($runningBalance, 2);
        }

        return response()->json([
            'customer' => $customer,
            'opening_balance' => (float)$customer->opening_balance,
            'current_balance' => (float)$customer->current_balance,
            'transactions' => $rows,
        ]);
    }

    /**
     * Supplier Ledger statement.
     */
    public function supplierLedger(Request $request, string $id): JsonResponse
    {
        $supplier = Party::findOrFail($id);

        $purchases = Purchase::where('supplier_id', $supplier->id)
            ->where('status', '!=', 'cancelled')
            ->whereNotIn('module_key', ['purchase_order', 'order'])
            ->select('id', 'invoice_number as doc_number', 'invoice_date as doc_date', 'module_key', 'grand_total', 'paid_amount')
            ->get();

        $payments = SupplierPayment::where('supplier_id', $supplier->id)
            ->select('id', 'reference_no as doc_number', 'payment_date as doc_date', 'amount', 'payment_mode', 'notes')
            ->get();

        $rows = [];
        foreach ($purchases as $p) {
            $isReturn = in_array($p->module_key, ['debit_note', 'purchase_return']);
            $rows[] = [
                'type' => $isReturn ? 'Debit Note' : 'Purchase Inward',
                'doc_number' => $p->doc_number,
                'doc_date' => (string)$p->doc_date,
                'credit' => $isReturn ? 0 : (float)$p->grand_total,
                'debit' => $isReturn ? (float)$p->grand_total : 0,
            ];
        }

        foreach ($payments as $pay) {
            $rows[] = [
                'type' => 'Disbursement',
                'doc_number' => $pay->doc_number ?: ('PAY-' . $pay->id),
                'doc_date' => (string)$pay->doc_date,
                'credit' => 0,
                'debit' => (float)$pay->amount,
                'payment_mode' => $pay->payment_mode,
                'notes' => $pay->notes,
            ];
        }

        usort($rows, fn($a, $b) => strcmp($a['doc_date'], $b['doc_date']));

        $runningBalance = (float)$supplier->opening_balance;
        foreach ($rows as &$r) {
            $runningBalance += ($r['credit'] - $r['debit']);
            $r['running_balance'] = round($runningBalance, 2);
        }

        return response()->json([
            'supplier' => $supplier,
            'opening_balance' => (float)$supplier->opening_balance,
            'current_balance' => (float)$supplier->current_balance,
            'transactions' => $rows,
        ]);
    }

    private function resolveTransactionStoreId(Request $request): int
    {
        $storeId = (int) ($request->input('store_id') ?: $request->get('active_store_id'));
        if (!$storeId) {
            abort(422, 'Select a store before saving this document.');
        }

        $this->assertStoreAccess($request, $storeId);

        return $storeId;
    }

    private function assertStoreAccess(Request $request, int $storeId): void
    {
        $user = $request->user();
        if (!$user || !$user->canAccessStore($storeId)) {
            abort(403, 'You do not have access to the selected store.');
        }
    }
}
