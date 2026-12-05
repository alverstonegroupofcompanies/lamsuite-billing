<?php

namespace App\Services\TillReports;

use Illuminate\Support\Facades\DB;

/**
 * Supplier ledger for the window (till row: SupplierLedgerRow): bills credit
 * the supplier, payments and debit notes debit them, and each supplier's
 * running balance starts from what was owed before the window opened.
 * A bill's "paid at purchase" amount is only what no recorded payment
 * explains, so a payment is never counted twice.
 */
class SupplierLedgerReport extends ArrayTillReport
{
    public function key(): string { return 'supplier-ledger'; }

    public function rules(): array
    {
        return ['supplier_id' => 'nullable|integer'];
    }

    public function defaultSort(): array { return ['entry_date', 'asc']; }

    protected function keepsOwnOrder(): bool { return true; }

    protected function sortKeys(): array { return ['entry_date']; }

    protected function searchColumns(): array { return ['supplier_name', 'voucher_no', 'voucher_type']; }

    protected function sums(): array { return ['debit_amount', 'credit_amount']; }

    protected function rows(int $storeId, array $window, array $filters): array
    {
        $supplier = isset($filters['supplier_id']) ? (int) $filters['supplier_id'] : null;
        $entries = $this->entries($storeId, $supplier, null, $window['to']);

        $opening = [];
        $rows = [];
        foreach ($entries as $e) {
            $key = $e['supplier_key'];
            $opening[$key] = round(($opening[$key] ?? 0) + $e['credit_amount'] - $e['debit_amount'], 2);

            if ($e['entry_date'] < $window['from']) {
                continue;
            }

            unset($e['supplier_key'], $e['sort']);
            $e['running_balance'] = $opening[$key];
            $rows[] = $e;
        }

        return $rows;
    }

    /** @return list<array<string,mixed>> */
    private function entries(int $storeId, ?int $supplier, ?string $from, string $to): array
    {
        $allocated = DB::table('payment_allocations')
            ->where('store_id', $storeId)
            ->where('payment_type', \App\Models\PaymentAllocation::TYPE_SUPPLIER_PAYMENT)
            ->where('document_type', \App\Models\PaymentAllocation::DOCUMENT_PURCHASE)
            ->groupBy('document_id')
            ->selectRaw('document_id, SUM(amount) as total');

        $bills = ReportSql::livePurchases('p', $storeId)
            ->leftJoinSub($allocated, 'al', 'al.document_id', '=', 'p.id')
            ->whereDate('p.invoice_date', '<=', $to)
            ->when($supplier, fn ($q) => $q->where('p.supplier_id', $supplier))
            ->get(['p.id', 'p.supplier_id', 'p.supplier_name', 'p.invoice_date', 'p.module_key', 'p.document_number',
                'p.invoice_number', 'p.supplier_invoice_no', 'p.grand_total', 'p.paid_amount', 'p.notes', 'al.total as allocated']);

        $out = [];
        foreach ($bills as $b) {
            $date = substr((string) $b->invoice_date, 0, 10);
            $key = $b->supplier_id ? 'id:' . $b->supplier_id : 'name:' . $b->supplier_name;
            $number = $b->document_number ?: $b->invoice_number;
            $grand = round((float) $b->grand_total, 2);
            $isReturn = in_array($b->module_key, ReportSql::PURCHASE_RETURN_KEYS, true);

            $out[] = $this->entry($key, $date, $b->supplier_name, $isReturn ? 'DEBIT NOTE' : 'PURCHASE',
                $isReturn ? (string) $number : (string) ($b->supplier_invoice_no ?: $number),
                $isReturn ? $grand : 0, $isReturn ? 0 : $grand, null, $b->notes, 0, (int) $b->id);

            $paidAtBill = round((float) $b->paid_amount - (float) ($b->allocated ?? 0), 2);
            if (!$isReturn && $paidAtBill > 0.005) {
                $out[] = $this->entry($key, $date, $b->supplier_name, 'PAYMENT', 'PAY-' . $number,
                    $paidAtBill, 0, null, 'Paid on purchase', 1, (int) $b->id);
            }
        }

        $payments = DB::table('supplier_payments as sp')
            ->leftJoin('parties as s', 's.id', '=', 'sp.supplier_id')
            ->where('sp.store_id', $storeId)
            ->whereDate('sp.payment_date', '<=', $to)
            ->when($supplier, fn ($q) => $q->where('sp.supplier_id', $supplier))
            ->get(['sp.id', 'sp.supplier_id', 's.name', 'sp.payment_date', 'sp.document_number', 'sp.amount',
                'sp.payment_mode', 'sp.notes']);

        foreach ($payments as $p) {
            $out[] = $this->entry('id:' . $p->supplier_id, substr((string) $p->payment_date, 0, 10), (string) $p->name,
                'PAYMENT', (string) ($p->document_number ?: 'PAY-' . $p->id), round((float) $p->amount, 2), 0,
                $p->payment_mode, $p->notes, 2, (int) $p->id);
        }

        usort($out, fn ($a, $b) => [$a['entry_date'], $a['sort']] <=> [$b['entry_date'], $b['sort']]);

        return $out;
    }

    private function entry(string $key, string $date, ?string $name, string $type, string $number, float $debit,
        float $credit, ?string $mode, ?string $notes, int $order, int $id): array
    {
        return [
            'supplier_key' => $key,
            'sort' => [$order, $id],
            'entry_date' => $date,
            'supplier_name' => (string) ($name ?: 'Supplier'),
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
