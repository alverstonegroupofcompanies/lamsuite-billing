<?php

namespace App\Http\Controllers\Api;

use App\Models\AuditLog;
use App\Models\InterStoreDocument;
use App\Models\InterStoreDocumentLine;
use App\Models\Invoice;
use App\Models\StoreTradingLink;
use App\Services\Trading\InterStoreDocumentService;
use App\Services\Trading\InterStoreMappingService;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

/**
 * IST (CR 2026-12-12): the counter's side of inter-store trading. Every read is
 * scoped to the caller's store through its links; a store outside a pair sees
 * nothing of it.
 */
class InterStoreController
{
    public function links(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);

        $links = StoreTradingLink::with(['sellerStore', 'buyerStore'])
            ->where('status', 'active')
            ->where(fn ($q) => $q->where('seller_store_id', $storeId)->orWhere('buyer_store_id', $storeId))
            ->orderBy('id')
            ->get()
            ->map(function (StoreTradingLink $link) use ($storeId) {
                $isSeller = (int) $link->seller_store_id === $storeId;
                $counterpart = $isSeller ? $link->buyerStore : $link->sellerStore;

                return [
                    'id' => $link->id,
                    'role' => $isSeller ? 'seller' : 'buyer',
                    'counterpart' => [
                        'store_id' => $counterpart?->id,
                        'name' => $counterpart?->name,
                        'gstin' => $counterpart?->gstin,
                        'state_code' => $counterpart?->state_code,
                    ],
                    // The party row in MY book that names the other store.
                    'party_id' => $isSeller ? $link->seller_party_id : $link->buyer_party_id,
                    'enabled' => $link->enabled,
                    'auto_accept' => $link->auto_accept,
                    'buyer_rate_rule' => $link->buyer_rate_rule,
                    'mismatch_tolerance_paise' => $link->mismatch_tolerance_paise,
                ];
            });

        return response()->json(['links' => $links]);
    }

    public function sendInvoice(Request $request, int $id, InterStoreDocumentService $service): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $invoice = Invoice::where('store_id', $storeId)->with('items')->findOrFail($id);

        $data = $request->validate(['to_store_id' => ['nullable', 'integer']]);
        $link = $service->resolveLinkForInvoice($invoice, isset($data['to_store_id']) ? (int) $data['to_store_id'] : null);

        $document = $service->send($invoice, $link, $request->user(), $request->header('X-Idempotency-Key'));

        return response()->json(
            ['document' => $this->summary($document->load('link.sellerStore', 'link.buyerStore'))],
            $document->wasRecentlyCreated ? 201 : 200
        );
    }

    public function documents(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $direction = (string) $request->query('direction', 'all');
        $status = trim((string) $request->query('status', ''));

        $query = InterStoreDocument::with(['link.sellerStore', 'link.buyerStore'])
            ->whereHas('link', fn ($q) => $q->where('seller_store_id', $storeId)->orWhere('buyer_store_id', $storeId))
            ->withCount(['lines', 'lines as unmapped_lines_count' => fn ($q) => $q->whereNull('buyer_product_id')]);

        if ($direction === 'incoming') {
            $query->whereHas('link', fn ($q) => $q->where('buyer_store_id', $storeId));
        } elseif ($direction === 'outgoing') {
            $query->whereHas('link', fn ($q) => $q->where('seller_store_id', $storeId));
        }

        if ($status !== '') {
            $statuses = array_values(array_intersect(InterStoreDocument::STATUSES, array_map('trim', explode(',', $status))));
            if ($statuses !== []) {
                $query->whereIn('status', $statuses);
            }
        }

        $documents = $query->orderByDesc('id')->limit(200)->get();

        return response()->json([
            'documents' => $documents->map(function (InterStoreDocument $document) {
                return $this->summary($document) + [
                    'lines_count' => (int) $document->lines_count,
                    'unmapped_lines_count' => (int) $document->unmapped_lines_count,
                ];
            }),
        ]);
    }

    public function showDocument(Request $request, int $id, InterStoreDocumentService $service): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $document = $this->findForStore($id, $storeId);
        $document->load(['lines.buyerProduct', 'link.sellerStore', 'link.buyerStore']);

        if ((int) $document->link->buyer_store_id === $storeId) {
            $service->markReceived($document, $request->user());
        }

        return response()->json([
            'document' => $this->summary($document),
            'lines' => $document->lines->map(fn (InterStoreDocumentLine $line) => $this->lineDetail($line)),
        ]);
    }

    public function mapLines(Request $request, int $id, InterStoreMappingService $mapping): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $document = $this->findForStore($id, $storeId);

        if ((int) $document->link->buyer_store_id !== $storeId) {
            throw ValidationException::withMessages(['document' => ['Only the receiving store maps these lines.']]);
        }
        if (!in_array($document->status, ['sent', 'received', 'in_review'], true)) {
            throw ValidationException::withMessages(['document' => ['This document is no longer open for mapping.']]);
        }

        $data = $request->validate([
            'lines' => ['required', 'array', 'min:1'],
            'lines.*.line_id' => ['required', 'integer'],
            'lines.*.buyer_product_id' => ['required', 'integer'],
            'lines.*.conversion_note' => ['nullable', 'string', 'max:300'],
        ]);

        $document->load('lines');
        $linesById = $document->lines->keyBy('id');

        foreach ($data['lines'] as $row) {
            $line = $linesById->get((int) $row['line_id']);
            if (!$line) {
                throw ValidationException::withMessages([
                    'lines' => ['Line ' . $row['line_id'] . ' is not on this document.'],
                ]);
            }
            $mapping->mapLine($document->link, $line, (int) $row['buyer_product_id'], $request->user(), $row['conversion_note'] ?? null);
        }

        if ($document->status !== 'in_review') {
            $document->update(['status' => 'in_review', 'received_at' => $document->received_at ?? now()]);
        }

        AuditLog::log(
            'ist_lines_mapped',
            'InterStoreDocument',
            (string) $document->id,
            null,
            ['lines' => array_map(fn ($row) => ['line_id' => (int) $row['line_id'], 'buyer_product_id' => (int) $row['buyer_product_id']], $data['lines'])],
            $storeId,
            $request->user()?->id
        );

        $document->load(['lines.buyerProduct', 'link.sellerStore', 'link.buyerStore']);

        return response()->json([
            'document' => $this->summary($document),
            'lines' => $document->lines->map(fn (InterStoreDocumentLine $line) => $this->lineDetail($line)),
        ]);
    }

    public function decide(Request $request, int $id, InterStoreDocumentService $service): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $document = $this->findForStore($id, $storeId);

        if ((int) $document->link->buyer_store_id !== $storeId) {
            throw ValidationException::withMessages(['document' => ['Only the receiving store decides on this document.']]);
        }

        $data = $request->validate([
            'decision' => ['required', 'in:accept_all,partial,reject'],
            'reason' => ['nullable', 'string', 'max:500'],
            'lines' => ['required_if:decision,partial', 'array'],
            'lines.*.line_id' => ['required_with:lines', 'integer'],
            'lines.*.accepted_qty' => ['required_with:lines', 'numeric', 'min:0'],
            'lines.*.reject_reason' => ['nullable', 'string', 'max:500'],
        ]);

        $service->decide($document, $data['decision'], $data['lines'] ?? [], $data['reason'] ?? null, $request->user());

        return response()->json(['document' => $this->summary($document->load('link.sellerStore', 'link.buyerStore'))]);
    }

    public function purchasePayload(Request $request, int $id, InterStoreDocumentService $service): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $document = $this->findForStore($id, $storeId);

        return response()->json($service->purchasePayload($document, $storeId));
    }

    /** IST-020: link the return this store has booked to the request it answers. */
    public function postReturn(Request $request, int $id, InterStoreDocumentService $service): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $document = $this->findForStore($id, $storeId);
        $data = $request->validate(['return_id' => ['required', 'integer']]);

        $service->postReturnRequest($document, $storeId, (int) $data['return_id'], $request->user());

        return response()->json(['document' => $this->summary($document->fresh()->load('link.sellerStore', 'link.buyerStore'))]);
    }

    public function cancelDocument(Request $request, int $id, InterStoreDocumentService $service): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $document = $this->findForStore($id, $storeId);

        if ((int) $document->link->seller_store_id !== $storeId) {
            throw ValidationException::withMessages(['document' => ['Only the sending store can withdraw this document.']]);
        }

        $data = $request->validate(['reason' => ['required', 'string', 'max:500']]);
        $service->cancel($document, $data['reason'], $request->user());

        return response()->json(['document' => $this->summary($document->load('link.sellerStore', 'link.buyerStore'))]);
    }

    public function resend(Request $request, int $id, InterStoreDocumentService $service): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $document = $this->findForStore($id, $storeId);

        if ((int) $document->link->seller_store_id !== $storeId) {
            throw ValidationException::withMessages(['document' => ['Only the sending store can send this document again.']]);
        }

        $service->resend($document, $request->user());

        return response()->json(['document' => $this->summary($document->load('link.sellerStore', 'link.buyerStore'))]);
    }

    private function findForStore(int $id, int $storeId): InterStoreDocument
    {
        return InterStoreDocument::with('link')
            ->where('id', $id)
            ->whereHas('link', fn ($q) => $q->where('seller_store_id', $storeId)->orWhere('buyer_store_id', $storeId))
            ->firstOrFail();
    }

    /** @return array<string, mixed> */
    private function summary(InterStoreDocument $document): array
    {
        $link = $document->link;

        return [
            'id' => $document->id,
            'kind' => $document->kind,
            'status' => $document->status,
            'link_id' => $document->link_id,
            'original_document_id' => $document->original_document_id,
            'seller_store' => $link?->sellerStore ? ['id' => $link->sellerStore->id, 'name' => $link->sellerStore->name] : null,
            'buyer_store' => $link?->buyerStore ? ['id' => $link->buyerStore->id, 'name' => $link->buyerStore->name] : null,
            'seller_invoice_number' => $document->seller_invoice_number,
            'seller_invoice_date' => $document->seller_invoice_date?->toDateString(),
            'seller_subtotal' => (float) $document->seller_subtotal,
            'seller_tax_total' => (float) $document->seller_tax_total,
            'seller_grand_total' => (float) $document->seller_grand_total,
            'buyer_purchase_number' => $document->buyer_purchase_number,
            'target_purchase_id' => $document->target_purchase_id,
            'target_return_id' => $document->target_return_id,
            'return_receiver_store_id' => $document->kind === 'return_request' && $link ? app(InterStoreDocumentService::class)->returnReceiverStoreId($document) : null,
            'buyer_grand_total' => $document->buyer_grand_total !== null ? (float) $document->buyer_grand_total : null,
            'mismatch_paise' => $document->mismatch_paise,
            'mismatch_reason' => $document->mismatch_reason,
            'reject_reason' => $document->reject_reason,
            'cancel_reason' => $document->cancel_reason,
            'sent_at' => $document->sent_at?->toIso8601String(),
            'received_at' => $document->received_at?->toIso8601String(),
            'decided_at' => $document->decided_at?->toIso8601String(),
            'posted_at' => $document->posted_at?->toIso8601String(),
            'cancelled_at' => $document->cancelled_at?->toIso8601String(),
        ];
    }

    /** @return array<string, mixed> */
    private function lineDetail(InterStoreDocumentLine $line): array
    {
        $buyer = $line->buyerProduct;

        return [
            'id' => $line->id,
            'seller_product_id' => (int) $line->seller_product_id,
            'seller_product_name' => $line->seller_product_name,
            'seller_barcode' => $line->seller_barcode,
            'seller_hsn' => $line->seller_hsn,
            'batch_no' => $line->batch_no,
            'expiry_date' => $line->expiry_date?->toDateString(),
            'mfg_date' => $line->mfg_date?->toDateString(),
            'mrp' => (float) $line->mrp,
            'qty' => (float) $line->qty,
            'free_qty' => (float) $line->free_qty,
            'loose_qty' => (float) $line->loose_qty,
            'free_loose_qty' => (float) $line->free_loose_qty,
            'units_per_pack' => (int) $line->units_per_pack,
            'unit_name' => $line->unit_name,
            'sub_unit_name' => $line->sub_unit_name,
            'unit_price' => (float) $line->unit_price,
            'discount_percent' => (float) $line->discount_percent,
            'discount_amount' => (float) $line->discount_amount,
            'gst_percent' => (float) $line->gst_percent,
            'cess_percent' => (float) $line->cess_percent,
            'taxable_amount' => (float) $line->taxable_amount,
            'tax_amount' => (float) $line->tax_amount,
            'total_amount' => (float) $line->total_amount,
            'buyer_product_id' => $line->buyer_product_id ? (int) $line->buyer_product_id : null,
            'buyer_product' => $buyer ? [
                'id' => $buyer->id,
                'name' => $buyer->name,
                'barcode' => $buyer->barcode,
                'units_per_pack' => (int) $buyer->units_per_pack,
                'mrp' => (float) $buyer->mrp,
                'gst_percent' => (float) $buyer->gst_percent,
            ] : null,
            'mapping_source' => $line->mapping_source,
            'accepted_qty' => $line->accepted_qty !== null ? (float) $line->accepted_qty : null,
            'rejected_qty' => $line->rejected_qty !== null ? (float) $line->rejected_qty : null,
            'reject_reason' => $line->reject_reason,
            'conversion_note' => $line->conversion_note,
        ];
    }
}