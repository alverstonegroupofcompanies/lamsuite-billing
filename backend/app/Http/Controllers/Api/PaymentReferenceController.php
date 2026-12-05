<?php

namespace App\Http\Controllers\Api;

use App\Models\InvoicePayment;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * T3.2: "has this cheque/UTR already been taken in?" is a question about the store's
 * book, so the store's server answers it. A till that guessed from its own copy
 * would miss bills filed at another counter — which is exactly the duplicate a
 * cashier needs to be warned about.
 *
 * A refunded payment released its instrument, so its reference is free again. The
 * match is exact: `UTR-12` is not a reuse of `UTR-123`.
 */
class PaymentReferenceController
{
    public function usage(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);

        $validated = $request->validate([
            'reference' => 'required|string|max:64',
        ]);

        $reference = trim($validated['reference']);

        $lines = InvoicePayment::query()
            ->with('invoice:id,invoice_number,invoice_date,grand_total')
            ->where('store_id', $storeId)
            ->where('reference_no', $reference)
            ->where('status', '!=', 'refunded')
            ->orderByDesc('created_at')
            ->limit(20)
            ->get()
            ->map(fn (InvoicePayment $payment) => [
                'invoice_id' => (string) $payment->invoice_id,
                'invoice_number' => $payment->invoice?->invoice_number ?? (string) $payment->invoice_id,
                'invoice_date' => $payment->invoice?->invoice_date,
                'payment_mode' => $payment->payment_mode,
                'amount' => (float) $payment->amount,
                'reference_no' => $payment->reference_no,
                'status' => $payment->status,
                'counter_code' => $payment->counter_code,
                'received_by' => $payment->received_by,
            ]);

        return response()->json([
            'success' => true,
            'reference' => $reference,
            'used' => $lines->isNotEmpty(),
            'used_by' => $lines->values()->all(),
        ]);
    }
}
