<?php

namespace App\Services\Purchase;

use App\Models\AuditLog;
use App\Models\PaymentAllocation;
use App\Models\Purchase;
use App\Models\SupplierPayment;
use App\Services\DocumentNumbering\NumberAllocator;
use App\Services\Parties\SupplierBalanceService;
use App\Services\Payments\PaymentAllocationService;

/**
 * A cash bill is paid as it is filed: it carries its own supplier payment, so the bill
 * reads paid, the supplier's balance does not move and the ledger shows both entries.
 * That payment follows the bill when it is revised, turned into credit or cancelled.
 */
class CashPurchaseSettlement
{
    public function __construct(
        private SupplierBalanceService $balances,
        private PaymentAllocationService $allocations,
        private NumberAllocator $numbers
    ) {
    }

    /** Call inside the bill's own transaction, after it has been posted. */
    public function sync(Purchase $purchase, ?int $userId = null): void
    {
        $storeId = (int) $purchase->store_id;
        $payment = SupplierPayment::where('store_id', $storeId)
            ->where('settles_purchase_id', $purchase->id)
            ->lockForUpdate()
            ->first();

        $payable = $purchase->payment_type === 'cash'
            && strtolower((string) $purchase->status) !== 'cancelled'
            && !PurchasePostingService::isReturnModule($purchase->module_key)
            && !PurchasePostingService::isOrderModule($purchase->module_key);
        $paid = (float) $purchase->paid_amount;

        if ($payment) {
            $paid -= $this->undo($payment, $purchase);
        }

        $amount = $payable ? round((float) $purchase->grand_total - max(0, $paid), 2) : 0.0;

        // A bill filed only by name has no supplier account to pay into.
        if (!$purchase->supplier_id) {
            if ($payable) {
                $purchase->forceFill(['paid_amount' => $purchase->grand_total])->save();
            }

            return;
        }

        $purchase->forceFill(['paid_amount' => round(max(0, $paid), 2)])->save();

        if ($amount <= 0) {
            if ($payment) {
                AuditLog::log(
                    'cash_purchase_payment_reversed',
                    'SupplierPayment',
                    (string) $payment->id,
                    ['amount' => (float) $payment->amount, 'document_number' => $payment->document_number],
                    ['purchase_id' => $purchase->id],
                    $storeId,
                    $userId
                );
                $payment->delete();
            }

            return;
        }

        $fields = [
            'supplier_id' => $purchase->supplier_id,
            'amount' => $amount,
            'payment_date' => $purchase->invoice_date?->toDateString() ?? now()->toDateString(),
        ];

        if ($payment) {
            $payment->update($fields);
        } else {
            $number = $this->numbers->reserve(
                $storeId,
                'supplier_payment',
                now()->toDateString(),
                ['document_table' => 'supplier_payments']
            );
            $payment = SupplierPayment::create($fields + [
                'store_id' => $storeId,
                'document_number' => $number->number,
                'payment_mode' => 'Cash',
                'settles_purchase_id' => $purchase->id,
                'notes' => 'Cash purchase ' . ($purchase->document_number ?? $purchase->invoice_number),
                'created_by' => $userId,
            ]);
            $this->numbers->attach($number, 'supplier_payments', (int) $payment->id);
        }

        $this->allocations->allocateSupplierPayment(
            (int) $payment->id,
            $storeId,
            (int) $purchase->supplier_id,
            $amount,
            [['purchase_id' => $purchase->id, 'amount' => $amount]]
        );
        $this->balances->shift((int) $purchase->supplier_id, -$amount, $storeId);
        $purchase->refresh();
    }

    /** Takes the payment back off the supplier and the bill; returns what it had put on the bill. */
    private function undo(SupplierPayment $payment, Purchase $purchase): float
    {
        $rows = PaymentAllocation::where('payment_type', PaymentAllocation::TYPE_SUPPLIER_PAYMENT)
            ->where('payment_id', $payment->id)
            ->get();

        $onThisBill = 0.0;
        foreach ($rows as $row) {
            if ((int) $row->document_id === (int) $purchase->id) {
                $onThisBill += (float) $row->amount;
            }
            $row->delete();
        }

        $this->balances->shift((int) $payment->supplier_id, (float) $payment->amount, (int) $payment->store_id);

        return $onThisBill;
    }
}
