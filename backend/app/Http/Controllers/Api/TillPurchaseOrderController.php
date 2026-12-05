<?php

namespace App\Http\Controllers\Api;

use App\Http\Middleware\AuthenticateCounterProfile;
use App\Models\AuditLog;
use App\Models\Party;
use App\Models\Product;
use App\Models\Purchase;
use App\Models\PurchaseItem;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * ONL-001 — a purchase order raised at the till is the server's row, numbered by
 * the server.
 *
 * The order carries no stock and no bill, so it needs no DOC-001 series: it keeps
 * the store's existing `PO-<FY>-NNNN` book, which the admin panel draws the same
 * way. The counter's device token names the store, and a retry that names the
 * till's own order id is answered with the row the first attempt filed.
 */
class TillPurchaseOrderController
{
    public function index(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);

        $orders = Purchase::with('items')
            ->where('store_id', $storeId)
            ->whereIn('module_key', ['purchase_order', 'order'])
            ->when(trim((string) $request->query('search', '')), function ($q) use ($request) {
                $search = trim((string) $request->query('search'));
                $q->where(function ($inner) use ($search) {
                    $inner->where('invoice_number', 'like', "%{$search}%")
                        ->orWhere('supplier_name', 'like', "%{$search}%");
                });
            })
            ->orderByDesc('invoice_date')
            ->orderByDesc('id')
            ->limit(500)
            ->get();

        return response()->json([
            'success' => true,
            'data' => $orders->map(fn(Purchase $o) => $this->present($o)),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $counter = AuthenticateCounterProfile::counterFor($request);

        if (!$counter) {
            return response()->json([
                'success' => false,
                'error' => 'counter_unclaimed',
                'message' => 'This workstation is not on a counter yet. Ask the store owner for a counter activation code.',
            ], 409);
        }

        $validated = $request->validate([
            // The till's own document id: the replay key.
            'external_id' => 'nullable|string|max:64',
            'module_key' => 'nullable|in:po,pr,purchase_order,order',
            'supplier_id' => 'nullable',
            'supplier_name' => 'required|string|max:255',
            'supplier_gstin' => 'nullable|string|max:20',
            'po_date' => 'required|date',
            'expected_delivery_date' => 'nullable|date',
            'notes' => 'nullable|string|max:1000',
            'status' => 'nullable|in:draft,pending',
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'nullable',
            'items.*.product_name' => 'required|string|max:190',
            'items.*.hsn_code' => 'nullable|string|max:20',
            'items.*.ordered_qty' => 'required|numeric|min:0.01',
            'items.*.purchase_rate' => 'required|numeric|min:0',
            'items.*.gst_percent' => 'nullable|numeric|min:0|max:50',
        ]);

        $storeId = (int) $counter->store_id;
        $moduleKey = in_array($validated['module_key'] ?? null, ['pr', 'order'], true) ? 'order' : 'purchase_order';

        $supplierId = $this->resolveSupplierId($validated, $storeId);
        $productIds = $this->resolveLineProducts($validated['items'], $storeId);

        $externalId = trim((string) ($validated['external_id'] ?? '')) ?: null;
        if ($externalId !== null) {
            $replay = Purchase::where('store_id', $storeId)->where('external_id', $externalId)->first();
            if ($replay) {
                return response()->json([
                    'success' => true,
                    'replayed' => true,
                    'purchase_order' => $this->present($replay->load('items')),
                ], 201);
            }
        }

        $lines = [];
        $subtotal = 0.0;
        $taxTotal = 0.0;
        foreach ($validated['items'] as $idx => $raw) {
            $qty = round((float) $raw['ordered_qty'], 3);
            $rate = round((float) $raw['purchase_rate'], 4);
            $gst = round((float) ($raw['gst_percent'] ?? 0), 2);
            $taxable = round($qty * $rate, 2);
            $tax = round($taxable * $gst / 100, 2);
            $subtotal += $taxable;
            $taxTotal += $tax;

            $lines[] = [
                'product_id' => $productIds[$idx] ?? null,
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

        DB::beginTransaction();
        try {
            $allocation = $this->nextOrderNumber($storeId, $moduleKey);

            $order = Purchase::create([
                'store_id' => $storeId,
                'counter_id' => (string) $counter->id,
                'external_id' => $externalId,
                'supplier_id' => $supplierId,
                'supplier_name' => $validated['supplier_name'],
                'supplier_gstin' => $validated['supplier_gstin'] ?? null,
                // An order is not a supplier bill: its number is the store's order book,
                // and the supplier's own number only arrives with the goods on receipt.
                'invoice_number' => $allocation->number,
                'invoice_date' => $validated['po_date'],
                'expected_delivery_date' => $validated['expected_delivery_date'] ?? null,
                'module_key' => $moduleKey,
                'subtotal' => round($subtotal, 2),
                'tax_total' => round($taxTotal, 2),
                'grand_total' => round($subtotal + $taxTotal, 2),
                'status' => $validated['status'] ?? ($moduleKey === 'order' ? 'draft' : 'pending'),
                'notes' => $validated['notes'] ?? null,
            ]);

            foreach ($lines as $line) {
                PurchaseItem::create(array_merge($line, ['purchase_id' => $order->id]));
            }

            app(\App\Services\DocumentNumbering\NumberAllocator::class)->attach($allocation, 'purchases', (int) $order->id);

            AuditLog::log('create_purchase_order', 'Purchase', (string) $order->id, null, [
                'po_number' => $order->invoice_number,
                'supplier' => $order->supplier_name,
                'grand_total' => (float) $order->grand_total,
                'counter_code' => $counter->counter_code,
                'via' => 'counter_token',
            ], $storeId);

            DB::commit();
        } catch (\Throwable $e) {
            DB::rollBack();

            // Two deliveries of the same order raced; the other one won.
            if ($externalId !== null) {
                $winner = Purchase::where('store_id', $storeId)->where('external_id', $externalId)->first();
                if ($winner) {
                    return response()->json([
                        'success' => true,
                        'replayed' => true,
                        'purchase_order' => $this->present($winner->load('items')),
                    ], 201);
                }
            }

            return response()->json([
                'success' => false,
                'message' => 'Failed to save the purchase order: ' . $e->getMessage(),
            ], 500);
        }

        return response()->json([
            'success' => true,
            'message' => 'Purchase order filed.',
            'purchase_order' => $this->present($order->load('items')),
        ], 201);
    }

    private function present(Purchase $order): array
    {
        return array_merge($order->toArray(), [
            'po_number' => $order->invoice_number,
            'po_date' => optional($order->invoice_date)->toDateString(),
            'expected_delivery_date' => optional($order->expected_delivery_date)->toDateString(),
            'total_amount' => (float) $order->grand_total,
            'items' => $order->items->map(fn(PurchaseItem $i) => [
                'id' => (int) $i->id,
                'product_id' => $i->product_id !== null ? (int) $i->product_id : null,
                'product_name' => $i->product_name,
                'hsn_code' => $i->hsn_code,
                'ordered_qty' => (float) $i->qty,
                'received_qty' => (float) $i->received_qty,
                'purchase_rate' => (float) $i->purchase_rate,
                'gst_percent' => (float) $i->gst_percent,
                'total_amount' => (float) $i->total_amount,
            ])->all(),
        ]);
    }

    /**
     * DOC-001 / DOC-002: the store's order (PO) or requisition (PRQ) series,
     * drawn inside the transaction that files the order, so a failed save
     * consumes no number and two counters never share one.
     */
    private function nextOrderNumber(int $storeId, string $moduleKey): \App\Services\DocumentNumbering\Allocation
    {
        return app(\App\Services\DocumentNumbering\NumberAllocator::class)->reserve(
            $storeId,
            $moduleKey === 'order'
                ? \App\Services\DocumentNumbering\DocumentTypes::PURCHASE_REQUISITION
                : \App\Services\DocumentNumbering\DocumentTypes::PURCHASE_ORDER,
            // An order is numbered on the day it is raised; its own date is a
            // business field, so a back-dated order never reorders the book.
            now()->toDateString(),
            ['document_table' => 'purchases']
        );
    }

    /**
     * The till names its supplier by the id it stores locally (`sup_…`); a numeric id
     * must be this store's own party. An unresolvable supplier stays by name — the
     * order is real even when the party is not in the master yet.
     */
    private function resolveSupplierId(array $validated, int $storeId): ?int
    {
        $supplierId = $validated['supplier_id'] ?? null;

        if (is_numeric($supplierId)) {
            $local = Party::where('store_id', $storeId)->whereKey((int) $supplierId)->first();
            if (!$local) {
                throw ValidationException::withMessages([
                    'supplier_id' => ['This supplier does not belong to this store.'],
                ]);
            }

            return (int) $local->id;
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
     * @return array<int, int|null> the product row per line index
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
                        "items.{$idx}.product_id" => [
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
}
