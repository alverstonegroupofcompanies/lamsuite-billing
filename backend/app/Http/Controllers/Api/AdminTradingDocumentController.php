<?php

namespace App\Http\Controllers\Api;

use App\Models\AuditLog;
use App\Models\InterStoreDocument;
use App\Models\Notification;
use App\Models\Purchase;
use App\Models\StoreTradingLink;
use App\Services\Purchase\PurchaseBillService;
use App\Services\Trading\InterStoreDocumentService;
use App\Services\Webhook\WebhookOutboxService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\Response;

/**
 * IST-009/012: the owner's window onto every document travelling between their
 * stores — monitor, export, resend, cancel an unposted bill, reassign it to
 * another linked store, or post the accepted purchase on the buyer's behalf.
 */
class AdminTradingDocumentController
{
    use \App\Http\Controllers\Concerns\ScopesTradingAccess;

    public function __construct(private readonly InterStoreDocumentService $documents)
    {
    }

    public function index(Request $request): JsonResponse|Response
    {
        $query = InterStoreDocument::with(['link.sellerStore', 'link.buyerStore'])
            ->withCount(['lines', 'lines as unmapped_lines_count' => fn ($q) => $q->whereNull('buyer_product_id')]);

        if (!$request->attributes->get('store_scope_all')) {
            $storeIds = $this->readableStoreIds($request);
            $query->whereHas('link', fn ($q) => $q
                ->whereIn('seller_store_id', $storeIds)
                ->orWhereIn('buyer_store_id', $storeIds));
        }

        if ($request->query('link_id')) {
            $query->where('link_id', (int) $request->query('link_id'));
        }
        if ($request->query('kind')) {
            $query->where('kind', $request->query('kind'));
        }
        if ($request->query('status')) {
            $statuses = array_intersect(explode(',', (string) $request->query('status')), InterStoreDocument::STATUSES);
            if ($statuses !== []) {
                $query->whereIn('status', $statuses);
            }
        }
        if ($request->query('from')) {
            $query->whereDate('sent_at', '>=', $request->query('from'));
        }
        if ($request->query('to')) {
            $query->whereDate('sent_at', '<=', $request->query('to'));
        }
        if ($request->query('search')) {
            $search = trim((string) $request->query('search'));
            $query->where(fn ($q) => $q
                ->where('seller_invoice_number', 'like', '%' . $search . '%')
                ->orWhere('buyer_purchase_number', 'like', '%' . $search . '%'));
        }

        $documents = $query->orderByDesc('id')->limit(500)->get();

        if ($request->boolean('export')) {
            return $this->csv($documents);
        }

        return response()->json(['documents' => $documents]);
    }

    public function show(Request $request, int $id): JsonResponse
    {
        $document = $this->findReadableDocument($request, $id);
        $document->load(['lines.buyerProduct', 'link.sellerStore', 'link.buyerStore', 'sourceInvoice', 'targetPurchase', 'returnRequests']);

        $audits = AuditLog::where('entity_type', 'InterStoreDocument')
            ->where('entity_id', (string) $document->id)
            ->orderBy('id')
            ->get();

        return response()->json(['document' => $document, 'audits' => $audits]);
    }

    /** IST-009: nudge the buyer again, or reopen a refused/cancelled unposted bill. */
    /** Linked, enabled buyer stores this sales invoice may be sent to, plus any document already sent. */
    public function invoiceTargets(Request $request, int $id): JsonResponse
    {
        $invoice = $this->findSendableInvoice($request, $id);

        $links = StoreTradingLink::with('buyerStore:id,name,code')
            ->where('seller_store_id', $invoice->store_id)
            ->where('status', 'active')
            ->where('enabled', true)
            ->get()
            ->filter(fn (StoreTradingLink $link) => $request->user()->canAccessStore((int) $link->buyer_store_id))
            ->map(fn (StoreTradingLink $link) => [
                'store_id' => (int) $link->buyer_store_id,
                'name' => $link->buyerStore?->name,
                'code' => $link->buyerStore?->code,
                'auto_accept' => (bool) $link->auto_accept,
            ])
            ->values();

        $existing = InterStoreDocument::with('link.buyerStore:id,name')
            ->where('source_invoice_id', $invoice->id)->where('kind', 'invoice')->first();

        return response()->json([
            'targets' => $links,
            'document' => $existing ? [
                'id' => $existing->id,
                'status' => $existing->status,
                'to_store' => $existing->link?->buyerStore?->name,
            ] : null,
        ]);
    }

    /**
     * What sending to one store would do, line by line: the buyer product each
     * line already matches (read-only), or none — which means it will be added
     * to the buyer's catalog unless the owner picks a product.
     */
    public function invoicePreview(Request $request, int $id): JsonResponse
    {
        $invoice = $this->findSendableInvoice($request, $id);
        $data = $request->validate(['to_store_id' => 'required|integer']);
        $link = $this->documents->resolveLinkForInvoice($invoice, (int) $data['to_store_id']);
        $this->assertBothStoresReachable($request, (int) $link->seller_store_id, (int) $link->buyer_store_id);

        $mapping = app(\App\Services\Trading\InterStoreMappingService::class);
        $sellerProducts = \App\Models\Product::where('store_id', $invoice->store_id)
            ->whereIn('id', $invoice->items->pluck('product_id')->filter()->all())->get()->keyBy('id');

        $lines = [];
        foreach ($invoice->items->unique('product_id') as $item) {
            $seller = $sellerProducts->get($item->product_id);
            if (!$seller) {
                continue;
            }
            $match = $mapping->suggest($link, $seller);
            $lines[] = [
                'seller_product_id' => (int) $seller->id,
                'name' => $seller->name,
                'barcode' => $seller->barcode,
                'qty' => (float) $invoice->items->where('product_id', $item->product_id)->sum('qty'),
                'match' => $match ? $this->productRef($match) : null,
            ];
        }

        return response()->json(['lines' => $lines]);
    }

    /** Search the buyer store's catalog so the owner can pick a product for a line. */
    public function buyerProducts(Request $request, int $id): JsonResponse
    {
        $invoice = $this->findSendableInvoice($request, $id);
        $data = $request->validate(['to_store_id' => 'required|integer', 'search' => 'nullable|string|max:100']);
        $link = $this->documents->resolveLinkForInvoice($invoice, (int) $data['to_store_id']);
        $this->assertBothStoresReachable($request, (int) $link->seller_store_id, (int) $link->buyer_store_id);

        $term = trim((string) ($data['search'] ?? ''));
        $products = \App\Models\Product::where('store_id', $link->buyer_store_id)
            ->where('is_active', true)
            ->when($term !== '', fn ($q) => $q->where(fn ($w) => $w
                ->where('name', 'like', "%{$term}%")->orWhere('barcode', 'like', "%{$term}%")))
            ->orderBy('name')->limit(20)->get();

        return response()->json(['products' => $products->map(fn ($p) => $this->productRef($p))->values()]);
    }

    private function productRef(\App\Models\Product $product): array
    {
        return [
            'id' => (int) $product->id,
            'name' => $product->name,
            'barcode' => $product->barcode,
            'units_per_pack' => (int) $product->units_per_pack,
            'gst_percent' => (float) $product->gst_percent,
        ];
    }

    /**
     * Send one sales invoice to a linked store, exactly as the seller's counter would.
     * `mappings` pins a buyer product to a seller product; any line left without one
     * is matched automatically, else added to the buyer's catalog as a new product.
     */
    public function sendInvoice(Request $request, int $id): JsonResponse
    {
        $invoice = $this->findSendableInvoice($request, $id);
        $data = $request->validate([
            'to_store_id' => 'required|integer',
            'mappings' => 'nullable|array',
            'mappings.*.seller_product_id' => 'required|integer',
            'mappings.*.buyer_product_id' => 'nullable|integer',
            'create_missing' => 'nullable|boolean',
        ]);

        $link = $this->documents->resolveLinkForInvoice($invoice, (int) $data['to_store_id']);
        $this->assertBothStoresReachable($request, (int) $link->seller_store_id, (int) $link->buyer_store_id);

        $sellerIds = $invoice->items->pluck('product_id')->map(fn ($v) => (int) $v)->all();
        $picks = [];
        foreach ($data['mappings'] ?? [] as $row) {
            if (empty($row['buyer_product_id'])) {
                continue;
            }
            if (!in_array((int) $row['seller_product_id'], $sellerIds, true)) {
                throw ValidationException::withMessages(['mappings' => ['Product ' . $row['seller_product_id'] . ' is not on this invoice.']]);
            }
            $picks[(int) $row['seller_product_id']] = (int) $row['buyer_product_id'];
        }

        $document = $this->documents->send(
            $invoice,
            $link,
            $request->user(),
            $request->header('X-Idempotency-Key'),
            $picks,
            (bool) ($data['create_missing'] ?? true)
        );

        return response()->json(
            ['success' => true, 'document' => $document->load('link.sellerStore', 'link.buyerStore')],
            $document->wasRecentlyCreated ? 201 : 200
        );
    }

    private function findSendableInvoice(Request $request, int $id): \App\Models\Invoice
    {
        $invoice = \App\Models\Invoice::with('items')->findOrFail($id);
        if (!in_array((int) $invoice->store_id, $this->readableStoreIds($request), true)) {
            abort(404, 'This invoice is not visible to your store.');
        }

        return $invoice;
    }

    public function resend(Request $request, int $id): JsonResponse
    {
        $document = $this->findReadableDocument($request, $id);
        $link = $document->link;
        $this->assertBothStoresReachable($request, (int) $link->seller_store_id, (int) $link->buyer_store_id);

        $document = $this->documents->resend($document, $request->user());

        return response()->json(['success' => true, 'document' => $document->fresh()]);
    }

    public function cancel(Request $request, int $id): JsonResponse
    {
        $document = $this->findReadableDocument($request, $id);
        $link = $document->link;
        $this->assertBothStoresReachable($request, (int) $link->seller_store_id, (int) $link->buyer_store_id);

        $validated = $request->validate(['reason' => 'required|string|max:500']);

        $document = $this->documents->cancel($document, $validated['reason'], $request->user());

        return response()->json(['success' => true, 'document' => $document]);
    }

    /** IST-009: move an undecided bill onto another active pair of the same seller. */
    public function reassign(Request $request, int $id): JsonResponse
    {
        $document = $this->findReadableDocument($request, $id);
        $oldLink = $document->link;

        $validated = $request->validate(['to_store_id' => 'required|integer']);
        $toStoreId = (int) $validated['to_store_id'];

        if (!$document->isPending()) {
            throw ValidationException::withMessages([
                'document' => ['Only a document that has not been decided can be reassigned.'],
            ]);
        }
        if ($toStoreId === (int) $oldLink->buyer_store_id) {
            throw ValidationException::withMessages([
                'to_store_id' => ['The document already belongs to this store.'],
            ]);
        }

        $this->assertBothStoresReachable($request, (int) $oldLink->seller_store_id, $toStoreId);

        $newLink = StoreTradingLink::where('seller_store_id', $oldLink->seller_store_id)
            ->where('buyer_store_id', $toStoreId)
            ->where('status', 'active')
            ->where('enabled', true)
            ->first();
        if (!$newLink) {
            throw ValidationException::withMessages([
                'to_store_id' => ['No active trading link exists between these stores.'],
            ]);
        }

        $before = ['link_id' => $oldLink->id, 'buyer_store_id' => (int) $oldLink->buyer_store_id, 'status' => $document->status];

        DB::transaction(function () use ($document, $newLink) {
            // The old buyer's catalog choices mean nothing in the new store.
            $document->lines()->update([
                'buyer_product_id' => null,
                'mapping_source' => null,
                'conversion_note' => null,
                'accepted_qty' => null,
                'rejected_qty' => null,
                'reject_reason' => null,
            ]);

            $document->update([
                'link_id' => $newLink->id,
                'status' => 'sent',
                'sent_at' => now(),
                'received_at' => null,
                'decided_at' => null,
                'decided_by' => null,
                'reject_reason' => null,
                'cancel_reason' => null,
            ]);
        });

        AuditLog::log(
            'ist_document_reassigned',
            'InterStoreDocument',
            (string) $document->id,
            $before,
            ['link_id' => $newLink->id, 'buyer_store_id' => $toStoreId, 'status' => 'sent'],
            (int) $oldLink->seller_store_id,
            $request->user()?->id
        );

        $this->notify(
            $toStoreId,
            'inter_store_invoice_sent',
            'New invoice to review: ' . $document->seller_invoice_number,
            ($newLink->sellerStore?->name ?? 'A linked store') . ' sent invoice ' . $document->seller_invoice_number . ' (₹' . number_format((float) $document->seller_grand_total, 2) . ').',
            $document
        );

        return response()->json(['success' => true, 'document' => $document->fresh()->load('link')]);
    }

    /**
     * IST-011: post the accepted conversion on the buyer's behalf, through the
     * same PurchaseBillService the till's purchase entry uses — one path for
     * stock, ledger, supplier balance and tax.
     */
    /**
     * Status change on the buying store's behalf: accept every line (so the
     * purchase can be posted) or refuse the document. Partial decisions stay a
     * counter job — they need the person holding the goods.
     */
    public function decide(Request $request, int $id): JsonResponse
    {
        $document = $this->findReadableDocument($request, $id);
        if ($document->kind !== 'invoice') {
            throw ValidationException::withMessages(['document' => ['Only an invoice document can be accepted or rejected.']]);
        }
        $buyerStoreId = (int) $document->link->buyer_store_id;
        if (!$request->user()->canAccessStore($buyerStoreId)) {
            abort(403, 'You need access to the receiving store to decide on its documents.');
        }

        $data = $request->validate([
            'decision' => 'required|in:accept_all,reject',
            'reason' => 'nullable|string|max:500',
        ]);

        $document = $this->documents->decide($document, $data['decision'], [], $data['reason'] ?? null, $request->user());

        return response()->json(['success' => true, 'document' => $document->fresh()]);
    }

    public function post(Request $request, int $id): JsonResponse
    {
        $document = $this->findReadableDocument($request, $id);
        $buyerStoreId = (int) $document->link->buyer_store_id;
        if (!$request->user()->canAccessStore($buyerStoreId)) {
            abort(403, 'You need access to the receiving store to post its purchase.');
        }

        $validated = $request->validate([
            'mismatch_reason' => 'nullable|string|max:500',
            // IST-019: scheduled drugs still need the pharmacist's own PIN, whoever presses post.
            'pharmacist_id' => 'nullable',
            'pharmacist_pin' => 'nullable|string|max:20',
        ]);

        if ($document->target_purchase_id) {
            $existing = Purchase::find($document->target_purchase_id);
            if ($existing) {
                return response()->json([
                    'success' => true,
                    'replayed' => true,
                    'purchase' => $existing->load(['items', 'charges.allocations']),
                ]);
            }
        }

        $payload = $this->documents->purchasePayload($document, $buyerStoreId);

        if ($payload['unmapped_lines'] !== []) {
            throw ValidationException::withMessages([
                'document' => ['Map every accepted line before posting: ' . implode(', ', array_column($payload['unmapped_lines'], 'name'))],
            ]);
        }
        if ($payload['missing_charge_heads'] !== []) {
            throw ValidationException::withMessages([
                'document' => ['Create these charge heads in the receiving store first: ' . implode(', ', $payload['missing_charge_heads'])],
            ]);
        }
        if ($payload['lines'] === []) {
            throw ValidationException::withMessages([
                'document' => ['Nothing was accepted on this document, so there is no purchase to post.'],
            ]);
        }

        $supplierId = $payload['supplier']['id'] ?? null;
        $bill = [
            'supplier_name' => $payload['supplier']['name'] ?? ($document->link->sellerStore?->name ?? 'Linked store'),
            'supplier_gstin' => $payload['supplier_gstin'],
            'invoice_number' => $payload['invoice_number'],
            'invoice_date' => $payload['invoice_date'],
            'place_of_supply' => $payload['place_of_supply'],
            'lines' => $payload['lines'],
            'charges' => $payload['charges'],
            'pharmacist_id' => $validated['pharmacist_id'] ?? null,
            'pharmacist_pin' => $validated['pharmacist_pin'] ?? null,
        ];
        if ($supplierId !== null) {
            $bill['supplier_id'] = $supplierId;
        }

        $purchase = app(PurchaseBillService::class)->file(
            $buyerStoreId,
            $bill,
            $supplierId,
            array_column($payload['lines'], 'product_id'),
            null,
            null,
            $request->user()?->id,
            $document,
            $validated['mismatch_reason'] ?? null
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
            $buyerStoreId,
            'purchase',
            (string) $purchase->id
        );

        return response()->json([
            'success' => true,
            'purchase' => $purchase->load(['items', 'charges.allocations']),
            'document' => $document->fresh(),
        ], 201);
    }

    /** IST-012: per-pair reconciliation — what was sent vs what was booked. */
    public function reconciliation(Request $request): JsonResponse
    {
        $links = StoreTradingLink::with(['sellerStore', 'buyerStore']);
        if (!$request->attributes->get('store_scope_all')) {
            $storeIds = $this->readableStoreIds($request);
            $links->where(fn ($q) => $q->whereIn('seller_store_id', $storeIds)->orWhereIn('buyer_store_id', $storeIds));
        }

        $rows = [];
        foreach ($links->orderBy('id')->get() as $link) {
            $byStatus = InterStoreDocument::where('link_id', $link->id)
                ->selectRaw('status, count(*) as cnt, sum(seller_grand_total) as seller_total, sum(buyer_grand_total) as buyer_total, sum(mismatch_paise) as mismatch_paise')
                ->groupBy('status')
                ->get()
                ->keyBy('status');

            $rows[] = [
                'link_id' => $link->id,
                'seller_store' => $link->sellerStore?->only(['id', 'name']),
                'buyer_store' => $link->buyerStore?->only(['id', 'name']),
                'enabled' => (bool) $link->enabled,
                'status' => $link->status,
                'counts' => collect(InterStoreDocument::STATUSES)
                    ->mapWithKeys(fn (string $s) => [$s => (int) ($byStatus[$s]->cnt ?? 0)])
                    ->all(),
                'pending_documents_count' => collect(InterStoreDocument::PENDING_STATUSES)
                    ->sum(fn (string $s) => (int) ($byStatus[$s]->cnt ?? 0)),
                'seller_grand_total' => round((float) $byStatus->sum('seller_total'), 2),
                'buyer_grand_total' => round((float) $byStatus->sum('buyer_total'), 2),
                'mismatch_paise_total' => (int) $byStatus->sum('mismatch_paise'),
            ];
        }

        return response()->json(['links' => $rows]);
    }

    /** IST-012: the inter-store report by pair and period, with the tax split. */
    public function report(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'from' => 'required|date',
            'to' => 'required|date|after_or_equal:from',
            'link_id' => 'nullable|integer',
        ]);

        $links = StoreTradingLink::with(['sellerStore', 'buyerStore']);
        if (!$request->attributes->get('store_scope_all')) {
            $storeIds = $this->readableStoreIds($request);
            $links->where(fn ($q) => $q->whereIn('seller_store_id', $storeIds)->orWhereIn('buyer_store_id', $storeIds));
        }
        if (!empty($validated['link_id'])) {
            $links->whereKey((int) $validated['link_id']);
        }

        $pairs = [];
        foreach ($links->orderBy('id')->get() as $link) {
            $documents = InterStoreDocument::with('targetPurchase')
                ->where('link_id', $link->id)
                ->where('kind', 'invoice')
                ->whereDate('sent_at', '>=', $validated['from'])
                ->whereDate('sent_at', '<=', $validated['to'])
                ->get();

            $posted = $documents->where('status', 'posted');
            $purchases = $posted->map(fn (InterStoreDocument $d) => $d->targetPurchase)->filter();

            $pairs[] = [
                'link_id' => $link->id,
                'seller_store' => $link->sellerStore?->only(['id', 'name']),
                'buyer_store' => $link->buyerStore?->only(['id', 'name']),
                'documents_count' => $documents->count(),
                'posted_count' => $posted->count(),
                'pending_count' => $documents->filter(fn (InterStoreDocument $d) => $d->isPending())->count(),
                'rejected_count' => $documents->where('status', 'rejected')->count(),
                'cancelled_count' => $documents->where('status', 'cancelled')->count(),
                'seller_subtotal' => round((float) $documents->sum('seller_subtotal'), 2),
                'seller_tax_total' => round((float) $documents->sum('seller_tax_total'), 2),
                'seller_grand_total' => round((float) $documents->sum('seller_grand_total'), 2),
                'buyer_grand_total' => round((float) $posted->sum('buyer_grand_total'), 2),
                'cgst_total' => round((float) $purchases->sum('cgst_total'), 2),
                'sgst_total' => round((float) $purchases->sum('sgst_total'), 2),
                'igst_total' => round((float) $purchases->sum('igst_total'), 2),
                'mismatch_paise_total' => (int) $posted->sum('mismatch_paise'),
            ];
        }

        return response()->json([
            'period' => ['from' => $validated['from'], 'to' => $validated['to']],
            'pairs' => $pairs,
        ]);
    }

    private function findReadableDocument(Request $request, int $id): InterStoreDocument
    {
        $document = InterStoreDocument::with('link')->findOrFail($id);
        $storeIds = $this->readableStoreIds($request);
        if (!$document->link || count(array_intersect($document->link->storeIds(), $storeIds)) === 0) {
            abort(404, 'This document is not visible to your store.');
        }

        return $document;
    }

    private function notify(int $storeId, string $type, string $title, string $message, InterStoreDocument $document): void
    {
        Notification::create([
            'store_id' => $storeId,
            'type' => $type,
            'title' => $title,
            'message' => $message,
            'data' => [
                'document_id' => $document->id,
                'link_id' => $document->link_id,
                'kind' => $document->kind,
                'invoice_number' => $document->seller_invoice_number,
            ],
        ]);
    }

    private function csv($documents): Response
    {
        $handle = fopen('php://temp', 'r+');
        fputcsv($handle, [
            'ID', 'Kind', 'Status', 'Seller Store', 'Buyer Store', 'Invoice No', 'Invoice Date',
            'Seller Grand Total', 'Buyer Purchase No', 'Buyer Grand Total', 'Mismatch (paise)',
            'Sent At', 'Posted At',
        ]);
        foreach ($documents as $d) {
            fputcsv($handle, [
                $d->id,
                $d->kind,
                $d->status,
                $d->link?->sellerStore?->name,
                $d->link?->buyerStore?->name,
                $d->seller_invoice_number,
                $d->seller_invoice_date?->toDateString(),
                (float) $d->seller_grand_total,
                $d->buyer_purchase_number,
                $d->buyer_grand_total !== null ? (float) $d->buyer_grand_total : '',
                $d->mismatch_paise,
                $d->sent_at?->toIso8601String(),
                $d->posted_at?->toIso8601String(),
            ]);
        }
        rewind($handle);
        $csv = stream_get_contents($handle);
        fclose($handle);

        return response($csv, 200, [
            'Content-Type' => 'text/csv; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="inter-store-documents.csv"',
        ]);
    }
}