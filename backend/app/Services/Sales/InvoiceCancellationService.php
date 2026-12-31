<?php

namespace App\Services\Sales;

use App\Models\AuditLog;
use App\Models\Invoice;
use App\Models\Party;
use App\Models\PaymentAllocation;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\StockLedgerEntry;
use App\Services\DayClose\StoreDayCloseService;
use App\Services\Payments\GiftCardService;
use App\Services\Webhook\WebhookOutboxService;
use App\Support\Counter\CounterProfile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * The one place a sale is reversed. Both POST /api/invoices/{id}/cancel and the offline
 * sync queue go through here so a cancelled bill keeps its booked money and loses its
 * tender/stock the same way whether it was cancelled live or from a disconnected till.
 */
class InvoiceCancellationService
{
    public function cancel(
        Invoice $invoice,
        string $reason,
        ?int $userId = null,
        ?string $approvalToken = null,
        // T3.3: the cashier the counter names at the keyboard. A device token carries no
        // person, and the void's trail has to say who pressed it for the store's own audit.
        ?string $operatorName = null
    ): Invoice {
        $invoice->load('items');

        $quotation = strtolower((string) $invoice->module_key) === 'quotation';

        // G12: a counted day has nothing to gain from a reversal, and a quotation
        // never moved money, so only real bills are held to the closed-day rule.
        if (! $quotation) {
            app(StoreDayCloseService::class)->assertDayNotClosed(
                (int) $invoice->store_id,
                $invoice->invoice_date?->toDateString(),
                'invoice_cancel'
            );
        }

        DB::transaction(function () use ($invoice, $reason, $userId, $approvalToken, $quotation, $operatorName) {
            $oldStatus = (string) $invoice->status;

            $approval = null;
            // Only a counter can be excused, by its own profile; anyone else presents a grant.
            $counterId = \App\Support\RequestTenant::counterId(request());
            $counter = $counterId !== null ? \App\Models\Counter::find($counterId) : null;
            $needsGrant = $counter === null
                || CounterProfile::needsApprover(CounterProfile::resolve($counter), 'cancellations');

            if (! $quotation && $needsGrant) {
                $approval = app(InvoiceApprovalService::class)->consume(
                    $invoice,
                    'cancel',
                    $approvalToken,
                    $userId
                );
            }

            // A device-authenticated till has no person on the request, so the
            // grant's requester (or, failing that, the approver) is the audit trail.
            $cancelledBy = $userId ?? $approval?->requested_by_user_id ?? $approval?->approved_by_user_id;

            $invoice->update([
                'status' => 'cancelled',
                'cancel_reason' => $reason,
                'cancelled_at' => now(),
                'cancelled_by' => $cancelledBy,
            ]);

            $creditRefund = $this->reverseCustomerBalance($invoice);

            // Mark associated payments refunded
            $invoice->payments()->update(['status' => 'refunded']);

            // PAY-05: a receipt that settled this bill is free again.
            app(\App\Services\Payments\PaymentAllocationService::class)->releaseForDocument(
                \App\Models\PaymentAllocation::DOCUMENT_INVOICE,
                (int) $invoice->id,
                $cancelledBy
            );

            $this->refundGiftCardTenders($invoice, $userId);
            $this->restoreStock($invoice);

            // A void is one of the few actions that takes money and stock back out of a
            // closed day, so it must leave the same kind of trail whether it was pressed
            // on the till or replayed from a disconnected queue.
            AuditLog::log(
                'invoice_cancelled',
                'Invoice',
                (string) $invoice->id,
                ['status' => $oldStatus, 'grand_total' => (float) $invoice->grand_total],
                [
                    'status' => 'cancelled',
                    'reason' => $reason,
                    'credit_refunded' => round($creditRefund, 2),
                    'stock_restored' => true,
                    'approval_id' => $approval?->id,
                    'approved_by_user_id' => $approval?->approved_by_user_id,
                    'operator' => $operatorName,
                    // G12: the workstation that pressed cancel, which need not be the one that sold.
                    'cancelled_on_counter_id' => \App\Support\RequestTenant::counterId(request()),
                    'sold_on_counter_id' => $invoice->counter_id,
                ],
                (int) $invoice->store_id,
                $cancelledBy
            );

            // IST-014: the linked store's copy of this bill follows it — an
            // unposted document is cancelled, a posted one gets a return request.
            app(\App\Services\Trading\InterStoreDocumentService::class)->propagateInvoiceCancellation(
                $invoice,
                $reason,
                $cancelledBy
            );
        });

        app(WebhookOutboxService::class)->enqueue(
            'invoice.cancelled',
            [
                'id' => $invoice->id,
                'invoice_number' => $invoice->invoice_number,
                'grand_total' => (float) $invoice->grand_total,
                'customer_id' => $invoice->customer_id,
                'reason' => $reason,
                'cancelled_at' => optional($invoice->cancelled_at)->toIso8601String() ?? now()->toIso8601String(),
            ],
            $invoice->store_id,
            'invoice',
            (string) $invoice->id
        );

        return $invoice;
    }

    private function refundGiftCardTenders(Invoice $invoice, ?int $userId): void
    {
        $giftCardService = app(GiftCardService::class);
        foreach ($invoice->payments as $payment) {
            $mode = strtoupper(trim((string) $payment->payment_mode));
            if (!in_array($mode, ['GIFT CARD', 'GIFT VOUCHER', 'GIFT_VOUCHER', 'GIFT_CARD', 'GIFTCARD'], true)) {
                continue;
            }
            $extra = is_array($payment->extra_fields) ? $payment->extra_fields : [];
            $code = $extra['gift_card_code'] ?? $payment->reference_no ?? null;
            if (!$code) {
                continue;
            }
            try {
                $giftCardService->refund($invoice->store_id, (string) $code, (float) $payment->amount, $invoice->id, $userId);
            } catch (\Throwable $e) {
                Log::warning('[GiftCard] Refund on cancellation failed', [
                    'invoice_id' => $invoice->id,
                    'payment_id' => $payment->id,
                    'error' => $e->getMessage(),
                ]);
            }
        }
    }

    /**
     * Undo what this document did to the customer's account: the one rule for a till
     * cancel and a panel cancel. Run it before the tenders are marked refunded.
     * Returns the debt taken off a bill's customer.
     */
    public function reverseCustomerBalance(Invoice $invoice): float
    {
        $customer = $invoice->customer_id ? Party::find($invoice->customer_id) : null;
        if (!$customer) {
            return 0.0;
        }

        // A cancelled credit note takes back the credit it put on the customer's account.
        if (in_array($invoice->module_key, ['credit_note', 'sales_return'], true)) {
            $held = round((float) $invoice->grand_total - (float) $invoice->paid_amount, 2);
            if ($held > 0) {
                $customer->increment('current_balance', $held);
            }

            return 0.0;
        }

        // Store credit spent through Wallet goes back to the customer with the bill.
        // A tender a revision superseded has already been reversed.
        $owed = (float) $invoice->payments()
            ->whereIn('payment_mode', ['Credit', 'Wallet'])
            ->where(fn ($q) => $q->where('status', '!=', 'refunded')->orWhereNull('status'))
            ->sum('amount');

        // A bill with no tender lines owes whatever was not paid on it. Money from a
        // later receipt is not counted: that receipt has already come off the balance.
        if (!$invoice->payments()->exists()) {
            $receipts = (float) PaymentAllocation::where('document_type', PaymentAllocation::DOCUMENT_INVOICE)
                ->where('document_id', $invoice->id)
                ->sum('amount');
            $owed = round((float) $invoice->grand_total - max(0.0, (float) $invoice->paid_amount - $receipts), 2);
        }
        if ($owed > 0) {
            $customer->decrement('current_balance', $owed);
        }

        return max(0.0, $owed);
    }

    /**
     * The base units voiding this document still has to move, per item id: positive goes back
     * on the shelf, negative comes off it. Units a live credit note already brought back are
     * not restored a second time, and a note whose bill is cancelled has nothing left to take.
     *
     * @return array<int, float>
     */
    public function unitsToRestore(Invoice $invoice): array
    {
        $module = strtolower((string) $invoice->module_key);
        $isNote = in_array($module, ['credit_note', 'sales_return', 'debit_note'], true);

        // A credit note already put its units back when it was booked, so cancelling one has to take
        // them off again; restoring in both directions quietly inflates the shelf on every voided
        // return.
        $inward = $isNote ? -1.0 : 1.0;

        if ($isNote && $module !== 'debit_note' && $this->originalIsCancelled($invoice)) {
            return [];
        }

        $units = [];
        foreach ($invoice->items as $item) {
            if (!$item->product_id) {
                continue;
            }
            // A discarded or quarantined return line never reached the shelf, so voiding the note
            // that booked it has nothing to take back for that line.
            if ($isNote && !$item->restocksShelf()) {
                continue;
            }
            $units[(int) $item->id] = $this->baseUnits($item);
        }

        if (!$isNote) {
            $returned = $this->returnedUnits($invoice);
            foreach ($invoice->items as $item) {
                $id = (int) $item->id;
                if (!isset($units[$id])) {
                    continue;
                }
                // The note normally names the batch; one that does not is set against the product.
                foreach ([$item->product_id . '|' . $item->batch_no, $item->product_id . '|'] as $key) {
                    $take = min($units[$id], $returned[$key] ?? 0.0);
                    if ($take > 0) {
                        $units[$id] = round($units[$id] - $take, 4);
                        $returned[$key] -= $take;
                    }
                }
            }
        }

        return array_map(fn (float $qty) => $qty * $inward, $units);
    }

    /** A line is billed in packs plus loose pieces, so both count, at the line's own pack size. */
    private function baseUnits($item): float
    {
        $unitsPerPack = max(1, (float) ($item->units_per_pack ?: 1));

        return round(((float) $item->qty + (float) $item->free_qty) * $unitsPerPack
            + (float) $item->loose_qty + (float) $item->free_loose_qty, 4);
    }

    /** @return array<string, float> units put back on the shelf by this bill's live returns */
    private function returnedUnits(Invoice $invoice): array
    {
        $notes = Invoice::with('items')
            ->where('store_id', $invoice->store_id)
            ->whereIn('module_key', ['credit_note', 'sales_return'])
            ->where('status', '!=', 'cancelled')
            ->where(function ($q) use ($invoice) {
                $q->where('original_invoice_id', $invoice->id)
                    ->orWhere('original_invoice_number', $invoice->invoice_number);
            })
            ->get();

        $returned = [];
        foreach ($notes as $note) {
            foreach ($note->items as $item) {
                if (!$item->product_id || !$item->restocksShelf()) {
                    continue;
                }
                $key = $item->product_id . '|' . $item->batch_no;
                $returned[$key] = ($returned[$key] ?? 0.0) + $this->baseUnits($item);
            }
        }

        return $returned;
    }

    private function originalIsCancelled(Invoice $note): bool
    {
        if (!$note->original_invoice_id && !$note->original_invoice_number) {
            return false;
        }

        return Invoice::where('store_id', $note->store_id)
            ->where(function ($q) use ($note) {
                if ($note->original_invoice_id) {
                    $q->where('id', $note->original_invoice_id);
                } else {
                    $q->where('invoice_number', $note->original_invoice_number);
                }
            })
            ->where('status', 'cancelled')
            ->exists();
    }

    private function restoreStock(Invoice $invoice): void
    {
        $units = $this->unitsToRestore($invoice);

        foreach ($invoice->items as $item) {
            $qty = $units[(int) $item->id] ?? 0.0;
            if (abs($qty) < 0.0001) {
                continue;
            }

            $product = Product::find($item->product_id);
            $batch = null;
            if ($item->batch_no) {
                $batch = ProductBatch::where('store_id', $invoice->store_id)
                    ->where('product_id', $item->product_id)
                    ->where('batch_no', $item->batch_no)
                    ->lockForUpdate()
                    ->first();
            }

            if ($batch) {
                $batch->increment('stock_qty', $qty);
            }
            if ($product) {
                $product->increment('current_stock', $qty);
            }

            StockLedgerEntry::create([
                'store_id' => $invoice->store_id,
                'product_id' => $item->product_id,
                'batch_id' => $batch ? $batch->id : null,
                'counter_id' => $invoice->counter_id,
                'counter_code' => $invoice->counter_code,
                'location_name' => $invoice->location_name,
                'event_type' => $qty < 0 ? 'CREDIT_NOTE_CANCEL' : 'CANCEL_RESTORE',
                'qty_delta' => $qty,
                'reference_type' => 'INVOICE_CANCEL',
                'reference_id' => (string) $invoice->id,
                'balance_after' => $batch ? $batch->stock_qty : 0,
            ]);
        }
    }
}
