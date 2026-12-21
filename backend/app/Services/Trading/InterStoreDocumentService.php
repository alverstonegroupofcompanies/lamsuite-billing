<?php

namespace App\Services\Trading;

use App\Models\AuditLog;
use App\Models\InterStoreDocument;
use App\Models\InterStoreDocumentLine;
use App\Models\Invoice;
use App\Models\MasterLookup;
use App\Models\Notification;
use App\Models\Party;
use App\Models\ProductBatch;
use App\Models\Product;
use App\Models\Purchase;
use App\Models\StoreTradingLink;
use App\Models\User;
use App\Services\Purchase\PurchaseChargeService;
use App\Services\Tax\TaxEngine;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * IST-006/007/013/014: an invoice sent to a linked store becomes a document the
 * buyer reviews. The snapshot is frozen at send time — later edits to the
 * seller's catalog can never restate what the buyer was asked to accept.
 */
class InterStoreDocumentService
{
    /** Batch booked for an inter-store line the seller sold without one. */
    public const NO_BATCH = 'NO BATCH';

    public function __construct(private readonly InterStoreMappingService $mapping)
    {
    }

    /** The active, enabled pair this invoice may travel on, or a 422 the till can show. */
    public function resolveLinkForInvoice(Invoice $invoice, ?int $toStoreId): StoreTradingLink
    {
        if ($toStoreId === null && $invoice->customer_id) {
            $party = Party::find($invoice->customer_id);
            $meta = is_array($party?->meta) ? $party->meta : [];
            $partner = $meta['trading_partner_store_id'] ?? null;
            $toStoreId = $partner !== null ? (int) $partner : null;
        }

        if ($toStoreId === null) {
            throw ValidationException::withMessages([
                'to_store_id' => ['Name the store to send this invoice to.'],
            ]);
        }

        $link = StoreTradingLink::where('seller_store_id', $invoice->store_id)
            ->where('buyer_store_id', $toStoreId)
            ->where('status', 'active')
            ->first();

        if (!$link) {
            throw ValidationException::withMessages([
                'to_store_id' => ['No trading link with that store. Ask the owner to link the stores first.'],
            ]);
        }
        if (!$link->enabled) {
            throw ValidationException::withMessages([
                'to_store_id' => ['Trading with that store is switched off.'],
            ]);
        }

        return $link;
    }

    /**
     * Send once: a second send of the same invoice returns the document that
     * already exists (IST-013), never a second conversion.
     *
     * An owner sending from the admin panel may choose the buyer's product for a
     * line up front ($picks: seller_product_id => buyer_product_id) and may ask
     * that lines nobody matched be added to the buyer's catalog ($createMissing).
     * Both happen before the buyer is told, so auto-accept sees the final mapping.
     */
    public function send(
        Invoice $invoice,
        StoreTradingLink $link,
        ?User $user,
        ?string $idempotencyKey = null,
        array $picks = [],
        bool $createMissing = false
    ): InterStoreDocument
    {
        if ((int) $invoice->store_id !== (int) $link->seller_store_id) {
            throw ValidationException::withMessages(['invoice' => ['This invoice belongs to another store.']]);
        }
        if (strtolower((string) $invoice->status) === 'cancelled') {
            throw ValidationException::withMessages(['invoice' => ['A cancelled invoice cannot be sent to a store.']]);
        }
        if (strtolower((string) $invoice->module_key) === 'quotation' || $invoice->original_invoice_id) {
            throw ValidationException::withMessages(['invoice' => ['Only a posted sales invoice can be sent to a store.']]);
        }

        $existing = InterStoreDocument::where('source_invoice_id', $invoice->id)->where('kind', 'invoice')->first();
        if ($existing) {
            return $existing;
        }

        return DB::transaction(function () use ($invoice, $link, $user, $idempotencyKey, $picks, $createMissing) {
            $document = InterStoreDocument::create([
                'link_id' => $link->id,
                'kind' => 'invoice',
                'source_invoice_id' => $invoice->id,
                'status' => 'sent',
                'seller_invoice_number' => $invoice->invoice_number,
                'seller_invoice_date' => $invoice->invoice_date?->toDateString(),
                'seller_subtotal' => (float) $invoice->taxable_subtotal,
                'seller_tax_total' => (float) $invoice->tax_total,
                'seller_grand_total' => (float) $invoice->grand_total,
                'idempotency_key' => $idempotencyKey,
                'sent_by' => $user?->id,
                'sent_at' => now(),
                'created_by' => $user?->id,
            ]);

            $products = Product::where('store_id', $invoice->store_id)
                ->whereIn('id', $invoice->items->pluck('product_id')->filter()->all())
                ->get()
                ->keyBy('id');

            // IST-022: the seller's own batch is the source of the manufacturing
            // and expiry dates; an invoice line only remembers the batch number.
            $batches = ProductBatch::where('store_id', $invoice->store_id)
                ->whereIn('product_id', $invoice->items->pluck('product_id')->filter()->all())
                ->get()
                ->groupBy('product_id');

            foreach ($invoice->items as $item) {
                $product = $products->get($item->product_id);
                $batch = trim((string) $item->batch_no) !== ''
                    ? ($batches->get($item->product_id)?->firstWhere('batch_no', $item->batch_no))
                    : null;

                InterStoreDocumentLine::create([
                    'document_id' => $document->id,
                    'source_invoice_item_id' => $item->id,
                    'seller_product_id' => (int) $item->product_id,
                    'seller_product_name' => $item->product_name ?: $product?->name,
                    'seller_barcode' => $product?->barcode,
                    'seller_hsn' => $product?->hsn_sac_code,
                    'batch_no' => $item->batch_no,
                    'expiry_date' => ($item->expiry_date ?? $batch?->expiry_date)?->toDateString(),
                    'mfg_date' => $batch?->mfg_date?->toDateString(),
                    'mrp' => (float) $item->mrp,
                    'qty' => (float) $item->qty,
                    'free_qty' => (float) $item->free_qty,
                    'loose_qty' => (float) $item->loose_qty,
                    'free_loose_qty' => (float) $item->free_loose_qty,
                    'units_per_pack' => max(1, (int) $item->units_per_pack),
                    'unit_name' => $item->unit_name,
                    'sub_unit_name' => $item->sub_unit_name,
                    'unit_price' => (float) $item->unit_price,
                    'discount_percent' => (float) $item->discount_percent,
                    'discount_amount' => (float) $item->discount_amount,
                    'gst_percent' => (float) $item->gst_percent,
                    'cess_percent' => (float) $item->cess_rate,
                    'taxable_amount' => (float) $item->taxable_amount,
                    'tax_amount' => (float) $item->tax_amount,
                    'total_amount' => (float) $item->total_amount,
                ]);
            }

            AuditLog::log(
                'ist_document_sent',
                'InterStoreDocument',
                (string) $document->id,
                null,
                [
                    'invoice_number' => $invoice->invoice_number,
                    'to_store_id' => (int) $link->buyer_store_id,
                    'grand_total' => (float) $invoice->grand_total,
                    'lines' => $invoice->items->count(),
                ],
                (int) $invoice->store_id,
                $user?->id
            );

            if ($picks !== [] || $createMissing) {
                $this->applyOwnerChoices($document->load('lines'), $link, $picks, $createMissing, $user);
            }

            if ($link->notify_on_send) {
                $this->notify(
                    (int) $link->buyer_store_id,
                    'inter_store_invoice_sent',
                    'Invoice from ' . ($link->sellerStore?->name ?? 'linked store'),
                    sprintf(
                        '%s for ₹%s is waiting for your review.',
                        $invoice->invoice_number,
                        number_format((float) $invoice->grand_total, 2)
                    ),
                    $document,
                    $link
                );
            }

            if ($link->auto_accept) {
                $this->autoAccept($document->load('lines'), $link, $user);
            }

            return $document;
        });
    }

    /** Owner's picks first, then automatic matches, then (if asked) new catalog entries. */
    private function applyOwnerChoices(InterStoreDocument $document, StoreTradingLink $link, array $picks, bool $createMissing, ?User $user): void
    {
        $created = [];
        foreach ($document->lines as $line) {
            $pick = $picks[(int) $line->seller_product_id] ?? null;
            if ($pick) {
                $this->mapping->mapLine($link, $line, (int) $pick, $user);
                continue;
            }
            if ($this->mapping->resolveLine($link, $line, $user)) {
                continue;
            }
            if ($createMissing) {
                $product = $this->mapping->createAndMap($link, $line, $user);
                if ($product) {
                    $created[] = $product->name;
                }
            }
        }

        if ($created !== []) {
            AuditLog::log(
                'ist_products_created_on_send',
                'InterStoreDocument',
                (string) $document->id,
                null,
                ['buyer_store_id' => (int) $link->buyer_store_id, 'products' => $created],
                (int) $link->seller_store_id,
                $user?->id
            );
        }
    }

    /** IST-007: the buyer opened the document — it is now received. */
    public function markReceived(InterStoreDocument $document, ?User $user): void
    {
        if ($document->status !== 'sent') {
            return;
        }

        $document->update(['status' => 'received', 'received_at' => now()]);

        AuditLog::log(
            'ist_document_received',
            'InterStoreDocument',
            (string) $document->id,
            ['status' => 'sent'],
            ['status' => 'received'],
            (int) $document->link->buyer_store_id,
            $user?->id
        );
    }

    /**
     * IST-006/014: the seller withdraws an unposted document. A posted purchase
     * is never deleted — that path goes through a return request instead.
     */
    public function cancel(InterStoreDocument $document, string $reason, ?User $user, string $action = 'ist_document_cancelled'): InterStoreDocument
    {
        if (!$document->isPending()) {
            throw ValidationException::withMessages([
                'document' => ['Only a document that has not been posted can be cancelled.'],
            ]);
        }

        $before = ['status' => $document->status];

        $document->update([
            'status' => 'cancelled',
            'cancel_reason' => mb_substr(trim($reason), 0, 500),
            'cancelled_by' => $user?->id,
            'cancelled_at' => now(),
        ]);

        AuditLog::log(
            $action,
            'InterStoreDocument',
            (string) $document->id,
            $before,
            ['status' => 'cancelled', 'reason' => $reason],
            (int) $document->link->seller_store_id,
            $user?->id
        );

        $this->notify(
            (int) $document->link->buyer_store_id,
            'inter_store_invoice_cancelled',
            'Invoice withdrawn: ' . $document->seller_invoice_number,
            trim($document->seller_invoice_number . ' was cancelled by the sending store. ' . $reason),
            $document,
            $document->link
        );

        return $document;
    }

    /**
     * IST-009: nudge the buyer again, or reopen a refused/cancelled unposted
     * bill. The buyer's mappings survive a reopen; the old decision does not.
     */
    public function resend(InterStoreDocument $document, ?User $user): InterStoreDocument
    {
        if (in_array($document->status, ['posted', 'returned'], true)) {
            throw ValidationException::withMessages([
                'document' => ['A posted document cannot be sent again; open a return instead.'],
            ]);
        }

        $link = $document->link;
        $before = ['status' => $document->status];
        $reopened = in_array($document->status, ['cancelled', 'rejected'], true);

        DB::transaction(function () use ($document, $reopened) {
            if ($reopened) {
                $document->lines()->update([
                    'accepted_qty' => null,
                    'rejected_qty' => null,
                    'reject_reason' => null,
                ]);
            }

            $document->update([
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
            'ist_document_resent',
            'InterStoreDocument',
            (string) $document->id,
            $before,
            ['status' => 'sent', 'reopened' => $reopened],
            (int) $link->seller_store_id,
            $user?->id
        );

        $this->notify(
            (int) $link->buyer_store_id,
            'inter_store_invoice_resent',
            'Invoice sent again: ' . $document->seller_invoice_number,
            ($link->sellerStore?->name ?? 'A linked store') . ' sent invoice ' . $document->seller_invoice_number . ' for review again.',
            $document,
            $link
        );

        return $document;
    }

    /**
     * IST-014: a cancelled sales invoice takes its inter-store document with it.
     * Unposted → cancelled outright; already posted → a return request the buyer
     * must act on (posted documents are never deleted).
     */
    public function propagateInvoiceCancellation(Invoice $invoice, string $reason, ?int $userId): void
    {
        $document = InterStoreDocument::where('source_invoice_id', $invoice->id)
            ->where('kind', 'invoice')
            ->first();
        if (!$document || in_array($document->status, ['cancelled', 'returned'], true)) {
            return;
        }

        $user = $userId ? User::find($userId) : null;
        $note = 'Sales invoice ' . $invoice->invoice_number . ' cancelled: ' . $reason;

        if ($document->isPending()) {
            $this->cancel($document, $note, $user, 'ist_document_cancelled_with_invoice');

            return;
        }

        if ($document->status === 'posted') {
            $this->openReturnRequest($document, $note, $user);
        }
    }

    /** A return request mirrors the original snapshot; the other store reverses it through its normal return path. */
    public function openReturnRequest(InterStoreDocument $original, string $reason, ?User $user, bool $fromBuyer = false, ?int $sourcePurchaseId = null): InterStoreDocument
    {
        $existing = InterStoreDocument::where('original_document_id', $original->id)
            ->where('kind', 'return_request')
            ->whereIn('status', InterStoreDocument::PENDING_STATUSES)
            ->first();
        if ($existing) {
            return $existing;
        }

        return DB::transaction(function () use ($original, $reason, $user, $fromBuyer, $sourcePurchaseId) {
            $return = InterStoreDocument::create([
                'link_id' => $original->link_id,
                'kind' => 'return_request',
                'original_document_id' => $original->id,
                'source_invoice_id' => null,
                // A request the buyer opened names the buyer's return; the seller acts on it.
                'source_purchase_id' => $fromBuyer ? $sourcePurchaseId : null,
                'target_return_id' => $fromBuyer ? $sourcePurchaseId : null,
                'status' => 'sent',
                'seller_invoice_number' => $original->seller_invoice_number,
                'seller_invoice_date' => $original->seller_invoice_date?->toDateString(),
                'seller_subtotal' => $original->seller_subtotal,
                'seller_tax_total' => $original->seller_tax_total,
                'seller_grand_total' => $original->seller_grand_total,
                'cancel_reason' => mb_substr($reason, 0, 500),
                'sent_by' => $user?->id,
                'sent_at' => now(),
                'created_by' => $user?->id,
            ]);

            foreach ($original->lines as $line) {
                $copy = $line->replicate(['document_id', 'accepted_qty', 'rejected_qty', 'reject_reason']);
                $copy->document_id = $return->id;
                $copy->save();
            }

            AuditLog::log(
                'ist_return_request_opened',
                'InterStoreDocument',
                (string) $return->id,
                null,
                ['original_document_id' => $original->id, 'reason' => $reason, 'from_buyer' => $fromBuyer],
                (int) ($fromBuyer ? $original->link->buyer_store_id : $original->link->seller_store_id),
                $user?->id
            );

            $this->notify(
                (int) ($fromBuyer ? $original->link->seller_store_id : $original->link->buyer_store_id),
                'inter_store_return_request',
                'Return requested: ' . $original->seller_invoice_number,
                $reason,
                $return,
                $original->link
            );

            return $return;
        });
    }


    /**
     * IST-021: money recorded against a party that is a linked store is only one
     * side's word. The other store is asked to confirm; no payment row is ever
     * created for it. Returns true when a notice went out.
     */
    public function noticePayment(int $storeId, Party $party, float $amount, string $mode, string $reference, ?int $userId): bool
    {
        $partner = (int) (is_array($party->meta) ? ($party->meta['trading_partner_store_id'] ?? 0) : 0);
        if ($partner <= 0) {
            return false;
        }

        $link = StoreTradingLink::where('status', 'active')
            ->where(fn ($q) => $q
                ->where(fn ($w) => $w->where('seller_store_id', $storeId)->where('buyer_store_id', $partner)->where('seller_party_id', $party->id))
                ->orWhere(fn ($w) => $w->where('buyer_store_id', $storeId)->where('seller_store_id', $partner)->where('buyer_party_id', $party->id)))
            ->first();
        if (!$link) {
            return false;
        }

        $iAmSeller = (int) $link->seller_store_id === $storeId;
        $mine = $iAmSeller ? $link->sellerStore : $link->buyerStore;
        $text = sprintf(
            '%s recorded %s of ₹%s (%s). Please confirm in your books — nothing was entered for you.',
            $mine?->name ?? 'The linked store',
            $iAmSeller ? 'a receipt' : 'a payment',
            number_format($amount, 2),
            $reference !== '' ? $reference : $mode
        );

        AuditLog::log(
            'ist_payment_notice',
            'StoreTradingLink',
            (string) $link->id,
            null,
            ['amount' => $amount, 'mode' => $mode, 'reference' => $reference, 'recorded_by_seller' => $iAmSeller],
            $storeId,
            $userId
        );

        if ($link->notify_on_post) {
            $this->notify(
                $iAmSeller ? (int) $link->buyer_store_id : (int) $link->seller_store_id,
                'inter_store_payment_confirm',
                'Please confirm payment: ₹' . number_format($amount, 2),
                $text,
                null,
                $link
            );
        }

        return true;
    }

    /** The store that must book the return for this request: the seller when the buyer asked, else the buyer. */
    public function returnReceiverStoreId(InterStoreDocument $request): int
    {
        $link = $request->link;

        return $request->source_purchase_id !== null
            ? (int) $link->seller_store_id
            : (int) $link->buyer_store_id;
    }

    /**
     * IST-020: the receiving store has booked its normal return (purchase return
     * for the buyer, sales return for the seller). This links it to the request,
     * marks the request posted and — when the whole bill is back — the original
     * `returned`. Nothing is created here: the stock and ledger reversal already
     * happened in the normal return path.
     */
    public function postReturnRequest(InterStoreDocument $request, int $storeId, int $returnId, ?User $user): InterStoreDocument
    {
        if ($request->kind !== 'return_request') {
            throw ValidationException::withMessages(['document' => ['This is not a return request.']]);
        }
        if (!in_array($request->status, InterStoreDocument::PENDING_STATUSES, true)) {
            throw ValidationException::withMessages(['document' => ['This return request is already closed.']]);
        }
        if ($this->returnReceiverStoreId($request) !== $storeId) {
            throw ValidationException::withMessages(['document' => ['Only the store that was asked to take the goods back can answer this request.']]);
        }

        $original = InterStoreDocument::find($request->original_document_id);
        if (!$original) {
            throw ValidationException::withMessages(['document' => ['The original document is missing.']]);
        }
        $link = $request->link;
        $buyerActs = $storeId === (int) $link->buyer_store_id;

        if ($buyerActs) {
            $return = Purchase::where('store_id', $storeId)->whereKey($returnId)
                ->where('module_key', 'purchase_return')->first();
            if (!$return
                || (int) $return->supplier_id !== (int) $link->buyer_party_id
                || trim((string) $return->supplier_invoice_no) !== trim((string) $original->seller_invoice_number)) {
                throw ValidationException::withMessages(['return_id' => ['That purchase return is not against this seller invoice.']]);
            }
            $returnTotal = (float) $return->grand_total;
        } else {
            $return = Invoice::where('store_id', $storeId)->whereKey($returnId)
                ->where('module_key', 'credit_note')
                ->where('original_invoice_id', $original->source_invoice_id)->first();
            if (!$return) {
                throw ValidationException::withMessages(['return_id' => ['That sales return is not against the invoice that was sent.']]);
            }
            $returnTotal = abs((float) $return->grand_total);
        }

        $answered = InterStoreDocument::where('kind', 'return_request')
            ->where('target_return_id', $returnId)->where('status', 'posted')
            ->where('id', '!=', $request->id)
            ->whereHas('link', fn ($q) => $q->whereKey($request->link_id))->exists();
        if ($answered) {
            throw ValidationException::withMessages(['return_id' => ['That return already answers another request.']]);
        }

        return DB::transaction(function () use ($request, $original, $returnId, $returnTotal, $storeId, $user) {
            $request->update([
                'status' => 'posted',
                'target_return_id' => $returnId,
                'posted_by' => $user?->id,
                'posted_at' => now(),
                'buyer_grand_total' => $returnTotal,
            ]);

            $fullyReturned = $returnTotal + 0.009 >= (float) $original->seller_grand_total;
            if ($fullyReturned && $original->status === 'posted') {
                $original->update(['status' => 'returned']);
            }

            AuditLog::log(
                'ist_return_request_posted',
                'InterStoreDocument',
                (string) $request->id,
                ['status' => 'sent'],
                ['status' => 'posted', 'return_id' => $returnId, 'return_total' => $returnTotal, 'original_status' => $original->fresh()->status],
                $storeId,
                $user?->id
            );

            $link = $request->link;
            if ($link->notify_on_return) {
                $other = $storeId === (int) $link->buyer_store_id ? (int) $link->seller_store_id : (int) $link->buyer_store_id;
                $this->notify(
                    $other,
                    'inter_store_return_posted',
                    'Return booked: ' . $original->seller_invoice_number,
                    sprintf('The return of ₹%s against %s has been booked.', number_format($returnTotal, 2), $original->seller_invoice_number),
                    $request,
                    $link
                );
            }

            return $request->fresh();
        });
    }

    /**
     * IST-014: a sales return against an invoice that travelled to another store
     * takes its document along — unposted is withdrawn, posted opens a return
     * request the buyer acts on through its own purchase-return path.
     */
    public function propagateSalesReturn(Invoice $creditNote, ?int $userId): void
    {
        $originalId = $creditNote->original_invoice_id;
        if (!$originalId && $creditNote->original_invoice_number) {
            $originalId = Invoice::where('store_id', $creditNote->store_id)
                ->where('invoice_number', $creditNote->original_invoice_number)
                ->value('id');
        }
        if (!$originalId) {
            return;
        }

        $document = InterStoreDocument::where('source_invoice_id', $originalId)
            ->where('kind', 'invoice')
            ->first();
        if (!$document || in_array($document->status, ['cancelled', 'returned'], true)) {
            return;
        }

        $user = $userId ? User::find($userId) : null;
        $note = 'Sales return ' . $creditNote->invoice_number . ' against invoice ' . $document->seller_invoice_number;

        if ($document->isPending()) {
            $this->cancel($document, $note, $user, 'ist_document_cancelled_with_return');

            return;
        }

        if ($document->status === 'posted') {
            $this->openReturnRequest($document, $note, $user);
        }
    }

    /**
     * IST-014: the buyer returning converted goods opens a return request the
     * SELLER acts on — the mirror of a voided posted invoice.
     */
    public function propagatePurchaseReturn(Purchase $return, Purchase $original, ?int $userId): void
    {
        $document = InterStoreDocument::where('target_purchase_id', $original->id)
            ->where('kind', 'invoice')
            ->first();
        if (!$document || $document->status !== 'posted') {
            return;
        }

        $user = $userId ? User::find($userId) : null;
        $note = 'Purchase return ' . $return->invoice_number . ' by the receiving store against invoice ' . $document->seller_invoice_number;

        $this->openReturnRequest($document, $note, $user, true, (int) $return->id);
    }

    /**
     * IST-009: the buyer's decision. Quantities are base units; a partial
     * acceptance records what was refused and why, line by line.
     *
     * @param array<int, array{line_id:int, accepted_qty:float, reject_reason?:string}> $lines
     */
    public function decide(InterStoreDocument $document, string $decision, array $lines, ?string $reason, ?User $user): InterStoreDocument
    {
        if (!in_array($document->status, ['sent', 'received', 'in_review', 'accepted', 'partially_accepted'], true)) {
            throw ValidationException::withMessages([
                'document' => ['This document is no longer open for a decision.'],
            ]);
        }

        $document->load('lines');
        $before = ['status' => $document->status];

        if ($decision === 'reject') {
            if (trim((string) $reason) === '') {
                throw ValidationException::withMessages(['reason' => ['A rejection needs a reason the sending store can act on.']]);
            }
            foreach ($document->lines as $line) {
                $line->update([
                    'accepted_qty' => 0,
                    'rejected_qty' => $line->sellerBaseUnits(),
                    'reject_reason' => mb_substr(trim((string) $reason), 0, 500),
                ]);
            }
            $document->update([
                'status' => 'rejected',
                'reject_reason' => mb_substr(trim((string) $reason), 0, 500),
                'decided_by' => $user?->id,
                'decided_at' => now(),
            ]);
        } elseif ($decision === 'accept_all') {
            $unmapped = [];
            foreach ($document->lines as $line) {
                if (!$line->buyer_product_id && !$this->mapping->resolveLine($document->link, $line, $user)) {
                    $unmapped[] = $line->seller_product_name;
                }
            }
            if ($unmapped !== []) {
                throw ValidationException::withMessages([
                    'lines' => ['Map every line before accepting: ' . implode(', ', $unmapped)],
                ]);
            }
            foreach ($document->lines as $line) {
                $line->update(['accepted_qty' => $line->sellerBaseUnits(), 'rejected_qty' => 0, 'reject_reason' => null]);
            }
            $document->update(['status' => 'accepted', 'decided_by' => $user?->id, 'decided_at' => now()]);
        } elseif ($decision === 'partial') {
            $byId = $document->lines->keyBy('id');
            $decided = [];
            foreach ($lines as $row) {
                $line = $byId->get((int) ($row['line_id'] ?? 0));
                if (!$line) {
                    throw ValidationException::withMessages(['lines' => ['Line ' . ($row['line_id'] ?? '?') . ' is not on this document.']]);
                }
                $base = $line->sellerBaseUnits();
                $accepted = round((float) ($row['accepted_qty'] ?? 0), 3);
                if ($accepted < 0 || $accepted > $base + 0.0005) {
                    throw ValidationException::withMessages([
                        'lines' => [$line->seller_product_name . ': accepted quantity must be between 0 and ' . rtrim(rtrim(number_format($base, 3, '.', ''), '0'), '.') . ' base units.'],
                    ]);
                }
                $rejected = round($base - $accepted, 3);
                $lineReason = trim((string) ($row['reject_reason'] ?? $reason ?? ''));
                if ($rejected > 0 && $lineReason === '') {
                    throw ValidationException::withMessages([
                        'lines' => [$line->seller_product_name . ': a refused quantity needs a reason.'],
                    ]);
                }
                if (!$line->buyer_product_id && $accepted > 0 && !$this->mapping->resolveLine($document->link, $line, $user)) {
                    throw ValidationException::withMessages([
                        'lines' => [$line->seller_product_name . ': map this line before accepting any of it.'],
                    ]);
                }
                $line->update([
                    'accepted_qty' => $accepted,
                    'rejected_qty' => $rejected,
                    'reject_reason' => $rejected > 0 ? mb_substr($lineReason, 0, 500) : null,
                ]);
                $decided[$line->id] = ['accepted' => $accepted, 'rejected' => $rejected];
            }

            // Lines the decision did not mention are refused outright — silence
            // must never read as acceptance.
            foreach ($document->lines as $line) {
                if (!isset($decided[$line->id])) {
                    $lineReason = trim((string) ($reason ?? ''));
                    if ($lineReason === '') {
                        throw ValidationException::withMessages([
                            'reason' => ['Lines not in the decision are refused; give a reason for them.'],
                        ]);
                    }
                    $line->update([
                        'accepted_qty' => 0,
                        'rejected_qty' => $line->sellerBaseUnits(),
                        'reject_reason' => mb_substr($lineReason, 0, 500),
                    ]);
                }
            }

            $anyAccepted = $document->lines->contains(fn ($l) => (float) $l->accepted_qty > 0);
            $anyRejected = $document->lines->contains(fn ($l) => (float) $l->rejected_qty > 0);
            $status = $anyAccepted ? ($anyRejected ? 'partially_accepted' : 'accepted') : 'rejected';
            $document->update([
                'status' => $status,
                'reject_reason' => $status === 'rejected' ? mb_substr(trim((string) $reason), 0, 500) : $document->reject_reason,
                'decided_by' => $user?->id,
                'decided_at' => now(),
            ]);
        } else {
            throw ValidationException::withMessages(['decision' => ['Decision must be accept_all, partial or reject.']]);
        }

        AuditLog::log(
            'ist_document_decided',
            'InterStoreDocument',
            (string) $document->id,
            $before,
            ['status' => $document->status, 'decision' => $decision, 'reason' => $reason],
            (int) $document->link->buyer_store_id,
            $user?->id
        );

        if (in_array($document->status, ['rejected', 'partially_accepted'], true)) {
            $refused = $document->lines->filter(fn ($l) => (float) $l->rejected_qty > 0)
                ->map(fn ($l) => $l->seller_product_name . ' × ' . rtrim(rtrim(number_format((float) $l->rejected_qty, 3, '.', ''), '0'), '.'))
                ->implode(', ');
            $this->notify(
                (int) $document->link->seller_store_id,
                'inter_store_document_decided',
                ($document->status === 'rejected' ? 'Rejected: ' : 'Partially accepted: ') . $document->seller_invoice_number,
                trim(($reason ? $reason . ' ' : '') . ($refused !== '' ? 'Refused: ' . $refused : '')),
                $document,
                $document->link
            );
        }

        return $document;
    }

    /**
     * IST-010/013: the gate before a conversion writes anything. The document
     * must be this store's to post, accepted, unposted, and any total difference
     * beyond the pair's tolerance must carry a reason.
     */
    public function assertPostable(InterStoreDocument $document, int $storeId, float $grandTotal, ?string $mismatchReason): void
    {
        if ((int) $document->link->buyer_store_id !== $storeId) {
            throw ValidationException::withMessages(['inter_store_document_id' => ['This document belongs to another store\'s purchases.']]);
        }
        if ($document->target_purchase_id) {
            throw ValidationException::withMessages(['inter_store_document_id' => ['This invoice was already converted to a purchase.']]);
        }
        if (!in_array($document->status, ['accepted', 'partially_accepted'], true)) {
            throw ValidationException::withMessages(['inter_store_document_id' => ['Accept the document before creating its purchase.']]);
        }

        $mismatchPaise = (int) round(($grandTotal - (float) $document->seller_grand_total) * 100);
        $tolerance = (int) $document->link->mismatch_tolerance_paise;
        if (abs($mismatchPaise) > $tolerance && trim((string) $mismatchReason) === '') {
            throw ValidationException::withMessages([
                'mismatch_reason' => [sprintf(
                    'IST_MISMATCH_REASON_REQUIRED: the purchase total differs from the sales invoice by ₹%s. Record why before posting.',
                    number_format(abs($mismatchPaise) / 100, 2)
                )],
            ]);
        }
    }

    /** IST-011: stamped inside the purchase transaction, so both commit together. */
    public function markPosted(InterStoreDocument $document, Purchase $purchase, ?string $mismatchReason, ?int $userId): void
    {
        $mismatchPaise = (int) round(((float) $purchase->grand_total - (float) $document->seller_grand_total) * 100);

        $document->update([
            'status' => 'posted',
            'target_purchase_id' => $purchase->id,
            'buyer_purchase_number' => $purchase->document_number,
            'buyer_grand_total' => (float) $purchase->grand_total,
            'mismatch_paise' => $mismatchPaise,
            'mismatch_reason' => trim((string) $mismatchReason) !== '' ? mb_substr(trim((string) $mismatchReason), 0, 500) : null,
            'posted_by' => $userId,
            'posted_at' => now(),
        ]);

        AuditLog::log(
            'ist_document_posted',
            'InterStoreDocument',
            (string) $document->id,
            null,
            [
                'purchase_id' => $purchase->id,
                'purchase_number' => $purchase->document_number,
                'grand_total' => (float) $purchase->grand_total,
                'mismatch_paise' => $mismatchPaise,
            ],
            (int) $document->link->buyer_store_id,
            $userId
        );

        if ($document->link->notify_on_post) {
            $this->notify(
                (int) $document->link->seller_store_id,
                'inter_store_purchase_posted',
                'Purchase posted: ' . $document->seller_invoice_number,
                sprintf(
                    '%s booked your invoice as purchase %s (₹%s).',
                    $document->link->buyerStore?->name ?? 'The receiving store',
                    $purchase->document_number,
                    number_format((float) $purchase->grand_total, 2)
                ),
                $document,
                $document->link
            );
        }
    }

    /**
     * IST-009/010: everything the normal purchase entry needs to open prefilled —
     * supplier, bill number/date, converted lines at the pair's rate rule, the
     * seller's charges, and a paisa-exact preview of the buyer's own tax.
     *
     * @return array<string, mixed>
     */
    public function purchasePayload(InterStoreDocument $document, int $storeId): array
    {
        $link = $document->link;
        if ((int) $link->buyer_store_id !== $storeId) {
            throw ValidationException::withMessages(['document' => ['This document is not this store\'s to buy.']]);
        }

        $document->load(['lines.buyerProduct', 'sourceInvoice.charges']);
        $buyerStore = $link->buyerStore;
        $sellerStore = $link->sellerStore;
        $supplier = $link->buyerParty;

        $chargeService = app(PurchaseChargeService::class);
        $rawLines = [];
        $payloadLines = [];
        $unmapped = [];

        foreach ($document->lines as $line) {
            $accepted = $line->accepted_qty !== null ? (float) $line->accepted_qty : $line->sellerBaseUnits();
            if ($accepted <= 0) {
                continue;
            }
            $buyer = $line->buyerProduct;
            if (!$buyer) {
                $unmapped[] = ['line_id' => $line->id, 'name' => $line->seller_product_name];
                continue;
            }

            $sellerBase = $line->sellerBaseUnits();
            $buyerUpp = max(1, (int) $buyer->units_per_pack);
            $packs = (int) floor($accepted / $buyerUpp);
            $loose = round($accepted - $packs * $buyerUpp, 3);
            $gst = (float) $buyer->gst_percent;

            $notes = [];
            $fullAccept = abs($accepted - $sellerBase) < 0.0005;

            if ($link->buyer_rate_rule === 'buyer_mrp') {
                $rate = round((float) $buyer->mrp / (1 + $gst / 100), 2);
                $discountType = 'percent';
                $discountPercent = 0.0;
                $discountAmount = 0.0;
                $packQty = $packs;
                $looseQty = $loose;
                $freeQty = 0.0;
                $freeLooseQty = 0.0;
            } elseif ($buyerUpp === max(1, (int) $line->units_per_pack) && $fullAccept) {
                // Same pack, whole line: mirror the seller's own rate, discount
                // and free quantity so the engine repeats its exact paisa.
                $rate = (float) $line->unit_price;
                $discountType = (float) $line->discount_percent > 0 ? 'percent' : 'amount';
                $discountPercent = (float) $line->discount_percent;
                $discountAmount = (float) $line->discount_amount;
                $packQty = (float) $line->qty;
                $looseQty = (float) $line->loose_qty;
                $freeQty = (float) $line->free_qty;
                $freeLooseQty = (float) $line->free_loose_qty;
            } else {
                // Converted or partial: the engine prices in whole paise per
                // pack, so pick the nearest paisa rate and correct with a line
                // discount until the taxable value is the accepted share of the
                // seller's taxable value — to the paisa.
                $targetPaise = $sellerBase > 0
                    ? (int) round($accepted * ((float) $line->taxable_amount * 100 / $sellerBase))
                    : 0;
                $netBase = $sellerBase > 0 ? (float) $line->taxable_amount / $sellerBase : 0.0;
                $ratePaise = (int) round($netBase * $buyerUpp * 100);
                $grossAt = fn (int $r) => (int) round($packs * $r)
                    + ($loose > 0 ? (int) round($loose * $r / $buyerUpp) : 0);
                while ($grossAt($ratePaise) < $targetPaise) {
                    $ratePaise++;
                }
                $rate = $ratePaise / 100;
                $discountType = 'amount';
                $discountPercent = 0.0;
                $discountAmount = ($grossAt($ratePaise) - $targetPaise) / 100;
                $packQty = $packs;
                $looseQty = $loose;
                $freeQty = 0.0;
                $freeLooseQty = 0.0;
                if ((float) $line->free_qty > 0 || (float) $line->free_loose_qty > 0) {
                    $notes[] = 'Free quantity priced into the net rate';
                }
            }

            if ((int) $line->units_per_pack !== $buyerUpp) {
                $notes[] = 'Seller pack of ' . (int) $line->units_per_pack . ', this store packs of ' . $buyerUpp;
            }
            if ($line->conversion_note) {
                $notes[] = $line->conversion_note;
            }

            $raw = [
                'line_id' => $line->id,
                'product_id' => $buyer->id,
                'product_name' => $buyer->name,
                'hsn_code' => $buyer->hsn_sac_code,
                // The seller sold this line without a batch: book it under a visible
                // placeholder the buyer can rename later, rather than refusing the bill.
                'batch_no' => trim((string) $line->batch_no) !== '' ? $line->batch_no : self::NO_BATCH,
                'expiry_date' => $line->expiry_date?->toDateString(),
                'mfg_date' => $line->mfg_date?->toDateString(),
                'pack_qty' => $packQty,
                'loose_qty' => $looseQty,
                'free_qty' => $freeQty,
                'free_loose_qty' => $freeLooseQty,
                'units_per_pack' => $buyerUpp,
                'unit_name' => $buyer->unit_name ?? $line->unit_name,
                'sub_unit_name' => $buyer->sub_unit_name ?? $line->sub_unit_name,
                'purchase_rate' => $rate,
                'mrp' => (float) ($buyer->mrp ?: $line->mrp),
                'selling_rate' => (float) $buyer->sel_rate,
                'gst_percent' => $gst,
                'cess_percent' => (float) $line->cess_percent,
                'discount_type' => $discountType,
                'discount_percent' => $discountPercent,
                'discount_amount' => $discountAmount,
                'conversion_note' => $notes !== [] ? implode('; ', $notes) : null,
                'accepted_base_units' => $accepted,
            ];
            $rawLines[] = $raw;
            $payloadLines[] = $raw;
        }

        // The seller's charges travel with the bill, but a head belongs to one
        // store (R12): name the heads this store must create before posting.
        $charges = [];
        $missingHeads = [];
        if ($document->sourceInvoice) {
            $heads = MasterLookup::where('store_id', $storeId)->where('type', 'charge_head')->get();
            foreach ($document->sourceInvoice->charges as $charge) {
                $code = trim((string) $charge->head_code);
                $exists = $heads->contains(fn ($h) => mb_strtolower((string) $h->code) === mb_strtolower($code)
                    || mb_strtolower(trim((string) $h->name)) === mb_strtolower($code));
                if (!$exists) {
                    $missingHeads[] = $code;
                }
                $charges[] = [
                    'head_code' => $code,
                    'head_name' => $charge->head_name,
                    'amount' => (float) $charge->amount,
                    'gst_percent' => (float) $charge->gst_percent,
                    'note' => $charge->note,
                    'sac_code' => $charge->sac_code,
                    'spread_method' => $charge->spread_method,
                    'include_in_assessable' => (bool) $charge->include_in_assessable,
                ];
            }
        }

        $preview = null;
        if ($rawLines !== [] && $missingHeads === []) {
            $engineCharges = $charges !== []
                ? $chargeService->resolveForStore($storeId, $charges, $buyerStore?->state_code)
                : [];
            $preview = TaxEngine::calculateDocumentTaxes([
                'store_state' => $buyerStore?->state_code ?: '32',
                'customer_gstin' => $sellerStore?->gstin,
                'place_of_supply' => $buyerStore?->state_code,
                'default_tax_mode' => 'exclusive',
                'lines' => $chargeService->engineLines($rawLines),
                'bill_discount' => ['type' => 'amount', 'value' => 0],
                'charges' => $engineCharges,
                'separately_paid_in_payable' => $chargeService->separatelyPaidInPayable($storeId),
                'auto_round_off' => true,
            ]);
        }

        $buyerGrand = $preview !== null ? (float) $preview['grand_total'] : null;
        $mismatchPaise = $buyerGrand !== null
            ? (int) round(($buyerGrand - (float) $document->seller_grand_total) * 100)
            : null;
        $tolerance = (int) $link->mismatch_tolerance_paise;

        return [
            'document_id' => $document->id,
            'status' => $document->status,
            // IST-013: a converted document opens its purchase instead of a second one.
            'target_purchase_id' => $document->target_purchase_id,
            'buyer_purchase_number' => $document->buyer_purchase_number,
            'supplier' => $supplier ? [
                'id' => $supplier->id,
                'name' => $supplier->name,
                'gstin' => $supplier->gstin,
                'state_code' => $supplier->state_code,
            ] : null,
            'supplier_gstin' => $sellerStore?->gstin,
            'invoice_number' => $document->seller_invoice_number,
            'invoice_date' => $document->seller_invoice_date?->toDateString(),
            'payment_type' => 'credit',
            'place_of_supply' => $buyerStore?->state_code,
            'lines' => $payloadLines,
            'unmapped_lines' => $unmapped,
            'charges' => $charges,
            'missing_charge_heads' => array_values(array_unique($missingHeads)),
            'seller_totals' => [
                'subtotal' => (float) $document->seller_subtotal,
                'tax_total' => (float) $document->seller_tax_total,
                'grand_total' => (float) $document->seller_grand_total,
            ],
            'buyer_preview' => $preview !== null ? [
                'subtotal' => (float) $preview['gross_subtotal'],
                'tax_total' => (float) $preview['total_tax'],
                'cgst_total' => (float) $preview['cgst_total'],
                'sgst_total' => (float) $preview['sgst_total'],
                'igst_total' => (float) $preview['igst_total'],
                'round_off' => (float) $preview['round_off'],
                'grand_total' => $buyerGrand,
                'is_interstate' => (bool) $preview['is_inter_state'],
            ] : null,
            'mismatch_paise' => $mismatchPaise,
            'mismatch_tolerance_paise' => $tolerance,
            'mismatch_reason_required' => $mismatchPaise !== null && abs($mismatchPaise) > $tolerance,
        ];
    }

    /** Auto-accept only when every line found its article; otherwise a person reviews. */
    private function autoAccept(InterStoreDocument $document, StoreTradingLink $link, ?User $user): void
    {
        $unresolved = false;
        foreach ($document->lines as $line) {
            if ($line->buyer_product_id) {
                continue;
            }
            if (!$this->mapping->resolveLine($link, $line, $user)) {
                $unresolved = true;
            }
        }

        if ($unresolved) {
            return;
        }

        foreach ($document->lines as $line) {
            $line->update(['accepted_qty' => $line->sellerBaseUnits(), 'rejected_qty' => 0]);
        }

        $document->update(['status' => 'accepted', 'decided_at' => now(), 'decided_by' => $user?->id]);

        AuditLog::log(
            'ist_document_auto_accepted',
            'InterStoreDocument',
            (string) $document->id,
            ['status' => 'sent'],
            ['status' => 'accepted', 'auto_accept' => true],
            (int) $link->buyer_store_id,
            $user?->id
        );
    }

    private function notify(int $storeId, string $type, string $title, string $message, ?InterStoreDocument $document, StoreTradingLink $link): void
    {
        Notification::create([
            'store_id' => $storeId,
            'type' => $type,
            'title' => $title,
            'message' => $message,
            'data' => [
                'document_id' => $document?->id,
                'link_id' => $link->id,
                'kind' => $document?->kind,
                'seller_store_id' => (int) $link->seller_store_id,
                'invoice_number' => $document?->seller_invoice_number,
            ],
        ]);
    }
}