<?php

namespace App\Http\Controllers\Api;

use App\Models\CompanySetting;
use App\Models\AuditLog;
use App\Models\Party;
use App\Models\Product;
use App\Models\Purchase;
use App\Models\PurchaseItem;
use App\Models\Store;
use App\Services\Purchase\PurchaseChargeService;
use App\Services\Purchase\PurchasePostingService;
use App\Services\Tax\TaxEngine;
use App\Services\TillReports\ReportSql;
use App\Services\Webhook\WebhookOutboxService;
use App\Support\RequestTenant;
use Illuminate\Http\Request;
use Illuminate\Http\JsonResponse;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

class PurchaseController
{
    public function index(Request $request): JsonResponse
    {
        // G1-SEC: the store comes from the authenticated counter or the person's checked scope.
        // It used to fall back to "store 1", which let a till read another store's book.
        $storeId = RequestTenant::requireStoreId($request);
        $query = Purchase::with('items')->where('store_id', $storeId);

        // A debit note is a purchase row on the other side of the shelf, so the return screen asks
        // for the notes and the purchase screen asks for the inward bills instead of paging
        // through one mixed list.
        $module = strtolower(trim((string) $request->query('module', '')));
        $noteKeys = "'purchase_return', 'debit_note'";
        if ($module === 'purchase_returns') {
            $query->whereRaw("COALESCE(module_key, '') IN ({$noteKeys})");
        } elseif ($module === 'purchases') {
            $query->whereRaw(
                "COALESCE(module_key, '') NOT IN ({$noteKeys}, 'purchase_order', 'order', 'po')"
            );
        }

        if ($search = trim((string) $request->query('search', ''))) {
            $query->where(function ($q) use ($search) {
                $q->where('invoice_number', 'like', "%{$search}%")
                  ->orWhere('document_number', 'like', "%{$search}%")
                  ->orWhere('supplier_invoice_no', 'like', "%{$search}%")
                  ->orWhere('supplier_name', 'like', "%{$search}%");
            });
        }

        // A till names a party by the id it stores locally, so the filter resolves like the other
        // doors. A supplier this store has no row for has no bills here — never the whole book.
        if ($supplierKey = trim((string) $request->query('supplier_id', ''))) {
            $supplierId = $this->resolveStoreSupplierKey($storeId, $supplierKey);
            if ($supplierId === null) {
                $query->whereRaw('1 = 0');
            } else {
                $query->where('supplier_id', $supplierId);
            }
        }

        if ($request->has('status') && strtolower($request->query('status')) !== 'all') {
            $query->where('status', $request->query('status'));
        }

        $perPage = min(500, max(1, (int) $request->query('per_page', 50)));
        $purchases = $query->orderBy('invoice_date', 'desc')->orderBy('id', 'desc')->paginate($perPage);

        return response()->json($purchases);
    }

    public function store(Request $request): JsonResponse
    {
        // The bill is written to the store the caller is authorised for, never to whichever
        // store id the body happens to carry (G1-SEC).
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::find($storeId);
        $batchRequiredSetting = CompanySetting::where('store_id', $storeId)
            ->where('key', 'batch_required')
            ->first()?->value;
        $batchRequired = $batchRequiredSetting !== null
            ? (bool)$batchRequiredSetting
            : (($store->store_type ?? 'pharmacy') === 'pharmacy');

        $validated = $request->validate([
            'store_id' => 'nullable|integer',
            // The till's own durable id for this bill. A retry under a fresh idempotency
            // key, or a revise, matches the row the first attempt filed.
            'external_id' => 'nullable|string|max:64',
            // A till names its supplier by the id it stores locally (`sup_…`), not by the
            // server's row id; the resolver below maps either onto this store's party.
            'supplier_id' => 'nullable',
            'supplier_name' => 'required|string|max:255',
            'supplier_gstin' => 'nullable|string|max:20',
            'invoice_number' => 'required|string|max:50',
            'invoice_date' => 'required|date',
            'subtotal' => 'nullable|numeric',
            'tax_total' => 'nullable|numeric',
            'freight_charges' => 'nullable|numeric|min:0',
            'place_of_supply' => 'nullable|string|max:20',
            'bill_discount_type' => 'nullable|in:percent,amount',
            'bill_discount' => 'nullable|numeric|min:0',
            'round_off' => 'nullable|numeric',
            'grand_total' => 'nullable|numeric',
            'is_interstate' => 'nullable|boolean',
            'is_rcm' => 'nullable|boolean',
            'itc_eligibility' => 'nullable|string',
            'notes' => 'nullable|string|max:2000',
            'due_date' => 'nullable|date',
            'charges' => 'nullable|array',
            'charges.*.external_id' => 'nullable|string|max:64',
            'charges.*.seq' => 'nullable|integer|min:1',
            'charges.*.head_code' => 'required|string|max:40',
            'charges.*.head_name' => 'nullable|string|max:100',
            'charges.*.note' => 'nullable|string|max:1000',
            'charges.*.amount' => 'required|numeric',
            'charges.*.gst_percent' => 'required|numeric|min:0|max:100',
            'charges.*.cess_percent' => 'nullable|numeric|min:0|max:100',
            'charges.*.treatment' => 'nullable|in:add_to_cost,expense',
            'charges.*.spread_method' => 'nullable|in:value,quantity,weight',
            'charges.*.itc_eligibility' => 'nullable|in:eligible,ineligible,blocked,partial',
            'charges.*.include_in_assessable' => 'nullable|boolean',
            'charges.*.is_rcm' => 'nullable|boolean',
            'charges.*.paid_separately' => 'nullable|boolean',
            'charges.*.paid_to_label' => 'nullable|string|max:120',
            'charges.*.place_of_supply' => 'nullable|string|max:10',
            'charges.*.sac_code' => 'nullable|string|max:20',
            'lines' => 'required|array|min:1',
            'lines.*.product_id' => 'nullable',
            'lines.*.product_name' => 'required|string',
            'lines.*.hsn_code' => 'nullable|string|max:20',
            'lines.*.batch_no' => $batchRequired ? 'required|string' : 'nullable|string',
            'lines.*.mfg_date' => 'nullable|date',
            'lines.*.expiry_date' => $batchRequired ? 'required|string' : 'nullable|string',
            'lines.*.pack_qty' => 'nullable|numeric|min:0',
            'lines.*.gross_weight_kg' => 'nullable|numeric|min:0',
            'lines.*.loose_qty' => 'nullable|numeric|min:0',
            'lines.*.free_qty' => 'nullable|numeric|min:0',
            'lines.*.free_loose_qty' => 'nullable|numeric|min:0',
            'lines.*.units_per_pack' => 'nullable|integer|min:1',
            'lines.*.unit_name' => 'nullable|string|max:50',
            'lines.*.sub_unit_name' => 'nullable|string|max:50',
            'lines.*.scheme_rule' => 'nullable|string|max:50',
            'lines.*.mrp_includes_tax' => 'nullable|boolean',
            'lines.*.manufacturer_id' => 'nullable|string|max:64',
            'lines.*.manufacturer_name' => 'nullable|string|max:150',
            'lines.*.rack_location' => 'nullable|string|max:50',
            'lines.*.shelf_location' => 'nullable|string|max:50',
            'lines.*.batch_barcode' => 'nullable|string|max:100',
            'lines.*.batch_status' => 'nullable|in:active,blocked,quarantined,expired',
            'lines.*.qty' => 'nullable|numeric|min:0',
            'lines.*.purchase_rate' => 'required|numeric|min:0',
            'lines.*.ptr' => 'nullable|numeric|min:0',
            'lines.*.pts' => 'nullable|numeric|min:0',
            'lines.*.ptss' => 'nullable|numeric|min:0',
            'lines.*.discount_type' => 'nullable|in:percent,amount',
            'lines.*.discount_percent' => 'nullable|numeric|min:0',
            'lines.*.discount_amount' => 'nullable|numeric|min:0',
            'lines.*.mrp' => 'nullable|numeric',
            'lines.*.selling_rate' => 'nullable|numeric|min:0',
            'lines.*.gst_percent' => 'required|numeric',
            'lines.*.cess_percent' => 'nullable|numeric',
            'lines.*.total_amount' => 'nullable|numeric',
        ]);

        // The till's ids are its own (`sup_…`, product external ids); numeric ids name a
        // server row. Both are resolved to this store's rows before anything is written,
        // and a numeric id that names another store's row is refused by name.
        $supplierId = $this->resolveSupplierId($validated, (int) $storeId);
        $productIds = $this->resolveLineProducts($validated['lines'], (int) $storeId);

        // A retry that lost its idempotency key still names the bill it meant to file:
        // the row that carries this till id is that bill, and is answered instead of
        // letting the duplicate-bill guard refuse the operator's own retry.
        $externalId = isset($validated['external_id']) && trim((string) $validated['external_id']) !== ''
            ? trim((string) $validated['external_id'])
            : null;
        if ($externalId !== null) {
            $replay = Purchase::where('store_id', $storeId)->where('external_id', $externalId)->first();
            if ($replay) {
                return response()->json([
                    'success' => true,
                    'replayed' => true,
                    'purchase' => $replay->load(['items', 'charges.allocations']),
                ]);
            }
        }

        $storeStateCode = $store ? ($store->state_code ?: '32') : '32';
        $chargeService = app(PurchaseChargeService::class);
        $posting = app(PurchasePostingService::class);

        // AUD-01: this route is opened by a claimed counter, so the bill and every shelf
        // movement it causes name that counter, as a bill pushed through the sync queue does.
        $counter = \App\Http\Middleware\AuthenticateCounterProfile::counterFor($request);
        if ($counter && (int) $counter->store_id !== (int) $storeId) {
            $counter = null;
        }

        $purchase = DB::transaction(function () use ($validated, $supplierId, $productIds, $externalId, $storeId, $storeStateCode, $chargeService, $posting, $request, $counter) {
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
            $allocation = app(\App\Services\DocumentNumbering\NumberAllocator::class)->reserve(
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

            app(\App\Services\DocumentNumbering\NumberAllocator::class)
                ->attach($allocation, 'purchases', (int) $purchase->id);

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
                $request->user()?->id
            );

            // Money that is not goods still has to be stored: charge rows, their paisa-exact
            // spread across these item lines, the landed cost, and any expense register entry.
            $chargeService->post($purchase, $engineCharges, $engineLines, $calcResult, $itemIdsByLine, $request->user()?->id);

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
                $request->user()?->id
            );

            return $purchase;
        });

        app(WebhookOutboxService::class)->enqueue(
            'purchase.created',
            [
                'id' => $purchase->id,
                'invoice_number' => $purchase->invoice_number,
                'supplier_id' => $purchase->supplier_id,
                'supplier_name' => $purchase->supplier_name,
                'grand_total' => (float) $purchase->grand_total,
                'invoice_date' => optional($purchase->invoice_date)->toDateString(),
            ],
            (int) $storeId,
            'purchase',
            (string) $purchase->id
        );

        return response()->json([
            'success' => true,
            'purchase' => $purchase->load(['items', 'charges.allocations']),
        ], 201);
    }

    /**
     * A till's supplier, mapped onto this store's party. A numeric id must name a row of
     * this store (a foreign id is refused by name rather than reaching the scope trigger);
     * a till id is looked up by external id, then by GSTIN and finally by name. A supplier
     * that is not on the server yet posts the bill by its name, as the queue ingest does.
     */
    private function resolveSupplierId(array $validated, int $storeId): ?int
    {
        $supplierId = $validated['supplier_id'] ?? null;

        if (is_numeric($supplierId)) {
            $local = Party::where('store_id', $storeId)->whereKey((int) $supplierId)->first();
            if ($local) {
                return (int) $local->id;
            }

            throw ValidationException::withMessages([
                'supplier_id' => ['This supplier does not belong to this store.'],
            ]);
        }

        if (is_string($supplierId) && trim($supplierId) !== '') {
            $byExternal = Party::where('store_id', $storeId)
                ->where('external_id', trim($supplierId))
                ->value('id');
            if ($byExternal) {
                return (int) $byExternal;
            }
        }

        $gstin = trim((string) ($validated['supplier_gstin'] ?? ''));
        if ($gstin !== '') {
            $byGstin = Party::where('store_id', $storeId)->where('gstin', $gstin)->value('id');
            if ($byGstin) {
                return (int) $byGstin;
            }
        }

        return Party::where('store_id', $storeId)
            ->where('name', $validated['supplier_name'])
            ->value('id');
    }

    /**
     * The bill's product on every line, keyed by line index. A numeric id must be this
     * store's own row; a till id is matched by external id and then by name. A line whose
     * product is not in the master stays by name (product_id null), as the queue ingest
     * files it — the bill is real even when its catalogue row is not.
     *
     * @return array<int, int|null>
     */
    private function resolveLineProducts(array $lines, int $storeId): array
    {
        $resolved = [];

        foreach ($lines as $idx => $line) {
            $productId = $line['product_id'] ?? null;

            if (is_numeric($productId)) {
                $local = Product::where('store_id', $storeId)->whereKey((int) $productId)->first();
                if (!$local) {
                    throw ValidationException::withMessages([
                        "lines.{$idx}.product_id" => [
                            'Product "' . ($line['product_name'] ?? $productId) . '" does not belong to this store.',
                        ],
                    ]);
                }
                $resolved[$idx] = (int) $local->id;
                continue;
            }

            if (is_string($productId) && trim($productId) !== '') {
                $byExternal = Product::where('store_id', $storeId)
                    ->where('external_id', trim($productId))
                    ->value('id');
                if ($byExternal) {
                    $resolved[$idx] = (int) $byExternal;
                    continue;
                }
            }

            $resolved[$idx] = Product::where('store_id', $storeId)
                ->where('name', $line['product_name'])
                ->value('id');
        }

        return $resolved;
    }

    /**
     * ONL-001 — one inward bill, as the store filed it: its lines and its charge rows. The till
     * names it by the key it posted, the panel by the numeric row, and either only reaches this
     * store's book — the read used to be unscoped, so a counter could open another branch's bill.
     */
    public function show(Request $request, string $id): JsonResponse
    {
        $storeId = (int) RequestTenant::requireStoreId($request);
        $purchase = $this->findTillPurchase($storeId, $id);

        if ($purchase === null) {
            return response()->json([
                'success' => false,
                'error' => 'PURCHASE_NOT_FOUND',
                'message' => "This store has no inward bill \"{$id}\".",
            ], 404);
        }

        return response()->json(['data' => $purchase->load(['items', 'charges.allocations'])]);
    }

    /**
     * T3.4 — the price this store last paid for a product, read off its own inward book. The entry
     * screen hints a rate, MRP and pack ratio from it, and the answer must be the store's newest
     * bill rather than whichever bills this machine happened to type. A return and an order are not
     * prices the store paid; a cancelled bill is not one either.
     */
    public function lastInward(Request $request): JsonResponse
    {
        $storeId = (int) RequestTenant::requireStoreId($request);

        $none = response()->json(['success' => true, 'last' => null]);

        $productId = $this->resolveStoreProductId($storeId, (string) $request->query('product_id', ''));
        if ($productId === null) {
            return $none;
        }

        $supplierId = null;
        if (trim((string) $request->query('supplier_id', '')) !== '') {
            $supplierId = $this->resolveStoreSupplierKey($storeId, trim((string) $request->query('supplier_id')));
            if ($supplierId === null) {
                return $none;
            }
        }

        $excluded = array_merge(ReportSql::PURCHASE_RETURN_KEYS, ReportSql::PURCHASE_ORDER_KEYS);

        $query = DB::table('purchase_items as pi')
            ->join('purchases as p', 'p.id', '=', 'pi.purchase_id')
            ->where('p.store_id', $storeId)
            ->where('pi.product_id', $productId)
            ->where(fn ($q) => $q->where('p.status', '!=', 'cancelled')->orWhereNull('p.status'))
            ->where(fn ($q) => $q->whereNull('p.module_key')->orWhereNotIn('p.module_key', $excluded))
            ->whereNotNull('pi.purchase_rate');

        if ($supplierId !== null) {
            $query->where('p.supplier_id', $supplierId);
        }

        $row = $query
            ->orderByDesc('p.invoice_date')
            ->orderByDesc('p.id')
            ->orderByDesc('pi.id')
            ->select([
                'pi.id as item_id', 'pi.product_id', 'pi.product_name', 'pi.hsn_code', 'pi.batch_no',
                'pi.expiry_date', 'pi.pack_qty', 'pi.loose_qty', 'pi.units_per_pack', 'pi.purchase_rate',
                'pi.mrp', 'pi.selling_rate', 'pi.ptr', 'pi.pts', 'pi.ptss', 'pi.discount_type',
                'pi.discount_percent', 'pi.discount_amount', 'pi.gst_percent', 'pi.effective_unit_cost',
                'p.id as purchase_id', 'p.external_id', 'p.document_number', 'p.invoice_number',
                'p.supplier_invoice_no', 'p.invoice_date', 'p.supplier_id', 'p.supplier_name',
            ])
            ->first();

        if ($row === null) {
            return $none;
        }

        return response()->json([
            'success' => true,
            'last' => [
                'item_id' => (int) $row->item_id,
                'purchase_id' => (int) $row->purchase_id,
                'external_id' => $row->external_id,
                'purchase_number' => $row->document_number ?: $row->invoice_number,
                'supplier_invoice_no' => $row->supplier_invoice_no ?: $row->invoice_number,
                'purchase_date' => (string) $row->invoice_date,
                'supplier_id' => $row->supplier_id === null ? null : (int) $row->supplier_id,
                'supplier_name' => $row->supplier_name,
                'product_id' => (int) $row->product_id,
                'product_name' => $row->product_name,
                'hsn_code' => $row->hsn_code,
                'batch_no' => $row->batch_no,
                'expiry_date' => $row->expiry_date === null ? null : (string) $row->expiry_date,
                'pack_qty' => (float) $row->pack_qty,
                'loose_qty' => (float) $row->loose_qty,
                'units_per_pack' => (int) $row->units_per_pack,
                'purchase_rate' => round((float) $row->purchase_rate, 2),
                'mrp' => $row->mrp === null ? null : round((float) $row->mrp, 2),
                'selling_rate' => $row->selling_rate === null ? null : round((float) $row->selling_rate, 2),
                'ptr' => $row->ptr === null ? null : round((float) $row->ptr, 2),
                'pts' => $row->pts === null ? null : round((float) $row->pts, 2),
                'ptss' => $row->ptss === null ? null : round((float) $row->ptss, 2),
                'discount_type' => $row->discount_type,
                'discount_percent' => round((float) $row->discount_percent, 2),
                'discount_amount' => round((float) $row->discount_amount, 2),
                'gst_percent' => round((float) $row->gst_percent, 2),
                'effective_unit_cost' => $row->effective_unit_cost === null
                    ? null
                    : round((float) $row->effective_unit_cost, 2),
            ],
        ]);
    }

    /** The product on this store's shelf, by row id or by the key the till's directory holds. */
    private function resolveStoreProductId(int $storeId, string $key): ?int
    {
        if ($key === '') {
            return null;
        }

        if (is_numeric($key)) {
            return Product::where('store_id', $storeId)->whereKey((int) $key)->value('id') === null
                ? null
                : (int) $key;
        }

        return Product::where('store_id', $storeId)->where('external_id', $key)->value('id');
    }

    /** The supplier on this store's book, by row id or by the key the till's directory holds. */
    private function resolveStoreSupplierKey(int $storeId, string $key): ?int
    {
        if (is_numeric($key)) {
            return Party::where('store_id', $storeId)->whereKey((int) $key)->value('id') === null
                ? null
                : (int) $key;
        }

        return Party::where('store_id', $storeId)->where('external_id', $key)->value('id');
    }

    /**
     * ONL-001 — revise a filed inward bill from the till. The re-post (stock deltas,
     * charge spread, supplier balance) is the one the queue used to drive, now asked
     * for by name while the operator is still standing at the counter. The store's
     * document number is the server's: an edit never renumbers the bill.
     */
    public function update(Request $request, string $id): JsonResponse
    {
        $storeId = (int) RequestTenant::requireStoreId($request);
        $existing = $this->findTillPurchase($storeId, $id);
        if ($existing === null) {
            abort(404, 'Purchase bill not found.');
        }
        if (strtolower((string) $existing->status) === 'cancelled') {
            throw ValidationException::withMessages([
                'status' => ['A cancelled purchase bill cannot be revised.'],
            ]);
        }

        // The revise carries only what the operator changed; everything else keeps the
        // value the server already filed. The document number is never part of the edit.
        $pur = $existing->toArray();
        unset($pur['id'], $pur['items'], $pur['charges'], $pur['allocations']);
        $pur = array_merge($pur, $request->all());
        unset($pur['id'], $pur['purchase_number'], $pur['document_number']);
        $pur['external_id'] = $existing->external_id ?: null;
        $pur['module_key'] = $existing->module_key ?: 'purchase';
        if (!isset($pur['items']) && isset($pur['lines'])) {
            $pur['items'] = $pur['lines'];
        }

        $purchase = app(SyncController::class)->upsertSinglePurchase($request, $pur);

        return response()->json([
            'success' => true,
            'purchase' => $purchase->fresh(['items', 'charges.allocations']),
        ]);
    }

    /**
     * ONL-001 — void a filed inward bill. The bill keeps its number; stock, charges
     * and the supplier's balance are given back exactly once, and a revision of the
     * same cancellation is a no-op.
     */
    public function cancel(Request $request, string $id): JsonResponse
    {
        $storeId = (int) RequestTenant::requireStoreId($request);
        $existing = $this->findTillPurchase($storeId, $id);
        if ($existing === null) {
            abort(404, 'Purchase bill not found.');
        }
        if (strtolower((string) $existing->status) === 'cancelled') {
            return response()->json([
                'success' => true,
                'purchase' => $existing->load(['items', 'charges.allocations']),
            ]);
        }

        $validated = $request->validate([
            'reason' => 'nullable|string|max:500',
        ]);

        $pur = $existing->toArray();
        unset($pur['items'], $pur['charges'], $pur['allocations'], $pur['id']);
        $pur['external_id'] = $existing->external_id ?: null;
        $pur['status'] = 'cancelled';
        $pur['cancel_reason'] = $validated['reason'] ?? 'Cancelled at the till';

        $purchase = app(SyncController::class)->upsertSinglePurchase($request, $pur);

        return response()->json([
            'success' => true,
            'purchase' => $purchase->fresh(['items', 'charges.allocations']),
        ]);
    }

    /**
     * A till names a bill by its own durable id; the panel names the numeric row.
     * Either finds this store's bill and nothing else.
     */
    private function findTillPurchase(int $storeId, string $id): ?Purchase
    {
        return Purchase::where('store_id', $storeId)
            ->where(function ($query) use ($id) {
                $query->where('external_id', $id);
                if (is_numeric($id)) {
                    $query->orWhere('id', (int) $id);
                }
            })
            ->first();
    }
}
