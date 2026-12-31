<?php

namespace App\Services\TillReports;

use App\Models\PaymentAllocation;
use Illuminate\Support\Facades\DB;

/**
 * Customer ledger for the window (till row: CustomerLedgerRow): invoices debit
 * the customer, receipts and credit notes credit them, each customer's running
 * balance starts from what they owed before the window. Money taken on the bill
 * itself is a receipt only for the part no recorded receipt explains.
 */
class CustomerLedgerReport extends ArrayTillReport
{
    public function key(): string { return 'customer-ledger'; }

    public function rules(): array
    {
        return ['customer_id' => 'nullable|integer', 'customer_name' => 'nullable|string|max:190'];
    }

    public function defaultSort(): array { return ['entry_date', 'asc']; }

    protected function keepsOwnOrder(): bool { return true; }

    protected function sortKeys(): array { return ['entry_date']; }

    protected function searchColumns(): array { return ['customer_name', 'voucher_no', 'voucher_type', 'phone']; }

    protected function sums(): array { return ['debit_amount', 'credit_amount']; }

    protected function rows(int $storeId, array $window, array $filters): array
    {
        $customer = isset($filters['customer_id']) ? (int) $filters['customer_id'] : null;
        $name = isset($filters['customer_name']) ? trim($filters['customer_name']) : null;

        $allocated = DB::table('payment_allocations')->where('store_id', $storeId)
            ->where('payment_type', PaymentAllocation::TYPE_CUSTOMER_PAYMENT)
            ->where('document_type', PaymentAllocation::DOCUMENT_INVOICE)
            ->groupBy('document_id')->selectRaw('document_id, SUM(amount) as total');

        // Wallet spends credit a note already gave, so it is no new receipt.
        $walletPaid = DB::table('invoice_payments')->where('payment_mode', 'Wallet')
            ->where(fn ($q) => $q->where('status', '!=', 'refunded')->orWhereNull('status'))
            ->groupBy('invoice_id')->selectRaw('invoice_id, SUM(amount) as total');

        $docs = DB::table('invoices as i')
            ->leftJoinSub($walletPaid, 'wp', 'wp.invoice_id', '=', 'i.id')
            ->leftJoinSub($allocated, 'al', 'al.document_id', '=', 'i.id')
            ->where('i.store_id', $storeId)
            ->whereIn('i.module_key', array_merge(['invoice'], ReportSql::RETURN_KEYS))
            ->where(fn ($q) => $q->where('i.status', '!=', 'cancelled')->orWhereNull('i.status'))
            ->whereDate('i.invoice_date', '<=', $window['to'])
            ->where(fn ($q) => $q->whereNotNull('i.customer_id')->orWhere('i.payment_mode', 'Credit'))
            ->when($customer, fn ($q) => $q->where('i.customer_id', $customer))
            ->when($name, fn ($q) => $q->where('i.customer_name', 'like', '%' . $name . '%'))
            ->get(['i.id', 'i.customer_id', 'i.customer_name', 'i.customer_phone', 'i.invoice_date', 'i.module_key',
                'i.invoice_number', 'i.grand_total', 'i.paid_amount', 'i.payment_mode', 'al.total as allocated', 'wp.total as wallet']);

        $out = [];
        foreach ($docs as $d) {
            $key = $d->customer_id ? 'id:' . $d->customer_id : 'name:' . $d->customer_name;
            $date = substr((string) $d->invoice_date, 0, 10);
            $grand = round((float) $d->grand_total, 2);
            $isNote = in_array($d->module_key, ReportSql::RETURN_KEYS, true);

            $out[] = $this->entry($key, $date, $d, $isNote ? 'CREDIT NOTE' : 'INVOICE', (string) $d->invoice_number,
                $isNote ? 0 : $grand, $isNote ? $grand : 0, $d->payment_mode, null, [0, (int) $d->id]);

            $paidAtBill = round((float) $d->paid_amount - (float) ($d->allocated ?? 0) - (float) ($d->wallet ?? 0), 2);
            // Earlier releases filed an on-account note with paid_amount equal to its
            // total, though no money left the counter.
            $onAccount = in_array(str_replace(' ', '_', strtolower(trim((string) $d->payment_mode))),
                ['credit', 'credit_adjust', 'store_credit'], true);
            if ($isNote && !$onAccount && (float) $d->paid_amount > 0.005) {
                $out[] = $this->entry($key, $date, $d, 'REFUND', (string) $d->invoice_number,
                    round((float) $d->paid_amount, 2), 0, $d->payment_mode, 'Refunded on the note', [1, (int) $d->id]);
            }
            if (!$isNote && $paidAtBill > 0.005) {
                $out[] = $this->entry($key, $date, $d, 'PAYMENT', 'RCPT-' . $d->invoice_number, 0, $paidAtBill,
                    $d->payment_mode, 'Paid on the bill', [1, (int) $d->id]);
            }
        }

        $receipts = DB::table('customer_payments as cp')
            ->leftJoin('parties as c', 'c.id', '=', 'cp.customer_id')
            ->where('cp.store_id', $storeId)
            ->whereDate('cp.payment_date', '<=', $window['to'])
            ->when($customer, fn ($q) => $q->where('cp.customer_id', $customer))
            ->when($name, fn ($q) => $q->where('c.name', 'like', '%' . $name . '%'))
            ->get(['cp.id', 'cp.customer_id', 'c.name as customer_name', 'c.phone as customer_phone', 'cp.payment_date',
                'cp.document_number', 'cp.amount', 'cp.payment_mode', 'cp.notes']);

        foreach ($receipts as $r) {
            $out[] = $this->entry('id:' . $r->customer_id, substr((string) $r->payment_date, 0, 10), $r, 'PAYMENT',
                (string) ($r->document_number ?: 'RCPT-' . $r->id), 0, round((float) $r->amount, 2),
                $r->payment_mode, $r->notes, [2, (int) $r->id]);
        }

        usort($out, fn ($a, $b) => [$a['entry_date'], $a['sort']] <=> [$b['entry_date'], $b['sort']]);

        $balance = [];
        $rows = [];
        foreach ($out as $e) {
            $balance[$e['key']] = round(($balance[$e['key']] ?? 0) + $e['debit_amount'] - $e['credit_amount'], 2);
            if ($e['entry_date'] < $window['from']) {
                continue;
            }
            $e['running_balance'] = $balance[$e['key']];
            unset($e['key'], $e['sort']);
            $rows[] = $e;
        }

        return $rows;
    }

    private function entry(string $key, string $date, object $who, string $type, string $number, float $debit,
        float $credit, ?string $mode, ?string $notes, array $sort): array
    {
        return [
            'key' => $key,
            'sort' => $sort,
            'entry_date' => $date,
            'customer_name' => (string) ($who->customer_name ?: 'Customer'),
            'phone' => $who->customer_phone,
            'voucher_type' => $type,
            'voucher_no' => $number,
            'debit_amount' => $debit,
            'credit_amount' => $credit,
            'running_balance' => 0.0,
            'payment_mode' => $mode,
            'notes' => $notes,
        ];
    }
}
