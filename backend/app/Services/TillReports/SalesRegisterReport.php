<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/**
 * Sales register: one row per sales invoice in the window, tax from the item
 * rows (or the header when a bill has none), own-rate charges beside it. Row
 * shape = the till's SalesRegisterRow, so its grid and exports need no change.
 */
class SalesRegisterReport extends SqlTillReport
{
    public function key(): string
    {
        return 'sales-register';
    }

    public function rules(): array
    {
        return [
            'status' => 'nullable|in:issued,cancelled,all',
            'payment_mode' => 'nullable|string|max:30',
        ];
    }

    public function defaultSort(): array
    {
        return ['invoice_date', 'desc'];
    }

    protected function columns(): array
    {
        return [
            'invoice_id' => 'string', 'invoice_number' => 'string', 'invoice_date' => 'date',
            'customer_name' => 'string', 'customer_gstin' => 'string', 'place_of_supply' => 'string',
            'payment_mode' => 'string', 'taxable_subtotal' => 'float', 'cgst_amount' => 'float',
            'sgst_amount' => 'float', 'igst_amount' => 'float', 'tax_total' => 'float',
            'charges_amount' => 'float', 'round_off' => 'float', 'grand_total' => 'float',
            'status' => 'string', 'module_key' => 'string', 'created_at' => 'ms',
        ];
    }

    protected function defaults(): array
    {
        return ['customer_name' => 'Counter Customer', 'customer_gstin' => '-', 'payment_mode' => 'Cash',
            'status' => 'issued', 'module_key' => 'invoice'];
    }

    protected function searchColumns(): array
    {
        return ['invoice_number', 'customer_name', 'customer_gstin'];
    }

    protected function sums(): array
    {
        return ['taxable_subtotal', 'cgst_amount', 'sgst_amount', 'igst_amount', 'tax_total', 'grand_total'];
    }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $items = ReportSql::itemTaxByInvoice();

        $charges = DB::table('invoice_charges')
            ->selectRaw('invoice_id, SUM(total_amount) as total')
            ->where(fn ($q) => $q->where('include_in_assessable', false)->orWhereNull('include_in_assessable'))
            ->groupBy('invoice_id');

        [$taxable, $cgst, $sgst, $igst] = ReportSql::taxWithHeaderFallback('it', 'i');

        $query = DB::table('invoices as i')
            ->leftJoinSub($items, 'it', 'it.invoice_id', '=', 'i.id')
            ->leftJoinSub($charges, 'ch', 'ch.invoice_id', '=', 'i.id')
            ->where('i.store_id', $storeId)
            ->where('i.module_key', 'invoice')
            ->whereDate('i.invoice_date', '>=', $window['from'])
            ->whereDate('i.invoice_date', '<=', $window['to'])
            ->selectRaw("i.id as invoice_id, i.invoice_number, i.invoice_date, i.customer_name, i.customer_gstin,
                i.place_of_supply, i.payment_mode, {$taxable} as taxable_subtotal, {$cgst} as cgst_amount,
                {$sgst} as sgst_amount, {$igst} as igst_amount, ({$cgst}) + ({$sgst}) + ({$igst}) as tax_total,
                COALESCE(ch.total, 0) as charges_amount, i.round_off, i.grand_total, i.status, i.module_key, i.created_at");

        $status = $filters['status'] ?? 'issued';
        if ($status === 'cancelled') {
            $query->where('i.status', 'cancelled');
        } elseif ($status !== 'all') {
            $query->where(fn ($q) => $q->where('i.status', '!=', 'cancelled')->orWhereNull('i.status'));
        }

        if (!empty($filters['payment_mode']) && $filters['payment_mode'] !== 'all') {
            $query->whereRaw('LOWER(i.payment_mode) = ?', [strtolower($filters['payment_mode'])]);
        }

        return $query;
    }
}
