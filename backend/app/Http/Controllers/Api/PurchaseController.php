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
            'place_of_supply' => 'nullable|string|max:60',
            'bill_discount_type' => 'nullable|in:percent,amount',
            'bill_discount' => 'nullable|numeric|min:0',
            'round_off' => 'nullable|numeric',
            'grand_total' => 'nullable|numeric',
            'is_interstate' => 'nullable|boolean',
            'is_rcm' => 'nullable|boolean',
            'itc_eligibility' => 'nullable|string',
            'notes' => 'nullable|string|max:2000',
            'due_date' => 'nullable|date',
            'payment_type' => 'nullable|in:cash,credit',
            // The purchase order this bill receives, by the till's id for it or the row's.
            'po_id' => 'nullable|string|max:64',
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
            'charges.*.place_of_supply' => 'nullable|string|max:60',
            'charges.*.sac_code' => 'nullable|string|max:20',
            'lines' => 'required|array|min:1',
            'lines.*.product_id' => 'nullable',
            'lines.*.product_name' => 'required|string',
            'lines.*.hsn_code' => 'nullable|string|max:20',
            'lines.*.batch_no' => $batchRequired ? 'required|string' : 'nullable|string',
            'lines.*.mfg_date' => 'nullable|date',
            'lines.*.expiry_date' => 'nullable|string',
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
            // IST-011: filing this bill as the conversion of a sent inter-store
            // invoice. The document must belong to this store's buying leg.
            'inter_store_document_id' => 'nullable|integer',
            'mismatch_reason' => 'nullable|string|max:500',
            // IST-019: the pharmacist who vouches for scheduled drugs on a converted bill.
            'pharmacist_id' => 'nullable',
            'pharmacist_pin' => 'nullable|string|max:20',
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

        // AUD-01: this route is opened by a claimed counter, so the bill and every shelf
        // movement it causes name that counter, as a bill pushed through the sync queue does.
        $counter = \App\Http\Middleware\AuthenticateCounterProfile::counterFor($request);
        if ($counter && (int) $counter->store_id !== (int) $storeId) {
            $counter = null;
        }

        // IST-011: a conversion names the inter-store document it files; the
        // document must be on this store's buying leg.
        $interStoreDocument = null;
        if (!empty($validated["inter_store_document_id"])) {
            $interStoreDocument = \App\Models\InterStoreDocument::with("link")
                ->where("id", (int) $validated["inter_store_document_id"])
                ->whereHas("link", fn ($q) => $q->where("buyer_store_id", $storeId))
                ->firstOrFail();

            // IST-013: a retry opens the purchase the first attempt filed.
            if ($interStoreDocument->target_purchase_id) {
                $existing = Purchase::find($interStoreDocument->target_purchase_id);
                if ($existing) {
                    return response()->json([
                        'success' => true,
                        'replayed' => true,
                        'purchase' => $existing->load(['items', 'charges.allocations']),
                    ]);
                }
            }
        }

        $purchase = app(\App\Services\Purchase\PurchaseBillService::class)->file(
            (int) $storeId,
            $validated,
            $supplierId,
            $productIds,
            $externalId,
            $counter,
            $request->user()?->id,
            $interStoreDocument,
            $validated["mismatch_reason"] ?? null
        );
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
