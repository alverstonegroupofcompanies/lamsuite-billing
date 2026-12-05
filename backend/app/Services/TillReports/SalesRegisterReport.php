<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/**
 * Sales register: one row per sales invoice in the window, tax from the item
 * rows (or the header when a bill has none), own-rate charges beside it. Row
 * shape = the till's SalesRegisterRow, so its grid and exports need no change.
 */
class SalesRegisterReport implements TillReport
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

    public function sortable(): array
    {
        return [
            'invoice_date' => 'r.invoice_date',
            'invoice_number' => 'r.invoice_number',
            'customer_name' => 'r.customer_name',
            'payment_mode' => 'r.payment_mode',
            'taxable_subtotal' => 'r.taxable_subtotal',
            'tax_total' => 'r.tax_total',
            'grand_total' => 'r.grand_total',
        ];
    }

    public function defaultSort(): array
    {
        return ['invoice_date', 'desc'];
    }

    public function run(int $storeId, array $window, array $filters): array
    {
        $rows = DB::query()->fromSub($this->rowQuery($storeId, $window, $filters), 'r');

        $summary = (clone $rows)->selectRaw(
            'COUNT(*) as n, SUM(taxable_subtotal) as taxable, SUM(cgst_amount) as cgst, SUM(sgst_amount) as sgst,'
            . ' SUM(igst_amount) as igst, SUM(tax_total) as tax, SUM(grand_total) as grand'
        )->first();

        [$sort, $dir] = [$window['sort'], $window['dir']];
        $page = $rows->select('r.*')
            ->orderBy(DB::raw($this->sortable()[$sort]), $dir)
            ->orderBy('r.invoice_id', $dir)
            ->offset(($window['page'] - 1) * $window['page_size'])
            ->limit($window['page_size'])
            ->get();

        return [
            'rows' => $page->map(fn ($r) => [
                'invoice_id' => (string) $r->invoice_id,
                'invoice_number' => (string) $r->invoice_number,
                'invoice_date' => substr((string) $r->invoice_date, 0, 10),
                'customer_name' => $r->customer_name ?: 'Counter Customer',
                'customer_gstin' => $r->customer_gstin ?: '-',
                'place_of_supply' => (string) ($r->place_of_supply ?? ''),
                'payment_mode' => $r->payment_mode ?: 'Cash',
                'taxable_subtotal' => round((float) $r->taxable_subtotal, 2),
                'cgst_amount' => round((float) $r->cgst_amount, 2),
                'sgst_amount' => round((float) $r->sgst_amount, 2),
                'igst_amount' => round((float) $r->igst_amount, 2),
                'tax_total' => round((float) $r->tax_total, 2),
                'charges_amount' => round((float) $r->charges_amount, 2),
                'round_off' => round((float) $r->round_off, 2),
                'grand_total' => round((float) $r->grand_total, 2),
                'status' => $r->status ?: 'issued',
                'module_key' => $r->module_key ?: 'invoice',
                'created_at' => $r->created_at ? strtotime((string) $r->created_at) * 1000 : 0,
            ])->all(),
            'total_count' => (int) ($summary->n ?? 0),
            'summary' => [
                'taxable_subtotal' => round((float) ($summary->taxable ?? 0), 2),
                'cgst_amount' => round((float) ($summary->cgst ?? 0), 2),
                'sgst_amount' => round((float) ($summary->sgst ?? 0), 2),
                'igst_amount' => round((float) ($summary->igst ?? 0), 2),
                'tax_total' => round((float) ($summary->tax ?? 0), 2),
                'grand_total' => round((float) ($summary->grand ?? 0), 2),
            ],
        ];
    }

    private function rowQuery(int $storeId, array $window, array $filters): Builder
    {
        $items = DB::table('invoice_items')
            ->selectRaw('invoice_id, COUNT(*) as n,'
                . ' SUM(COALESCE(taxable_amount, total_amount - COALESCE(cgst_amount,0) - COALESCE(sgst_amount,0) - COALESCE(igst_amount,0))) as taxable,'
                . ' SUM(COALESCE(cgst_amount,0)) as cgst, SUM(COALESCE(sgst_amount,0)) as sgst, SUM(COALESCE(igst_amount,0)) as igst')
            ->groupBy('invoice_id');

        $charges = DB::table('invoice_charges')
            ->selectRaw('invoice_id, SUM(total_amount) as total')
            ->where(fn ($q) => $q->where('include_in_assessable', false)->orWhereNull('include_in_assessable'))
            ->groupBy('invoice_id');

        $taxable = 'CASE WHEN it.n > 0 THEN it.taxable ELSE COALESCE(i.taxable_subtotal, i.subtotal, 0) END';
        $cgst = 'CASE WHEN it.n > 0 THEN it.cgst ELSE COALESCE(i.cgst_total, 0) END';
        $sgst = 'CASE WHEN it.n > 0 THEN it.sgst ELSE COALESCE(i.sgst_total, 0) END';
        $igst = 'CASE WHEN it.n > 0 THEN it.igst ELSE COALESCE(i.igst_total, 0) END';

        $query = DB::table('invoices as i')
            ->leftJoinSub($items, 'it', 'it.invoice_id', '=', 'i.id')
            ->leftJoinSub($charges, 'ch', 'ch.invoice_id', '=', 'i.id')
            ->where('i.store_id', $storeId)
            ->where('i.module_key', 'invoice')
            ->whereDate('i.invoice_date', '>=', $window['from'])
            ->whereDate('i.invoice_date', '<=', $window['to'])
            ->selectRaw("i.id as invoice_id, i.invoice_number, i.invoice_date, i.customer_name, i.customer_gstin,
                i.place_of_supply, i.payment_mode, i.round_off, i.grand_total, i.status, i.module_key, i.created_at,
                {$taxable} as taxable_subtotal, {$cgst} as cgst_amount, {$sgst} as sgst_amount, {$igst} as igst_amount,
                ({$cgst}) + ({$sgst}) + ({$igst}) as tax_total, COALESCE(ch.total, 0) as charges_amount");

        $status = $filters['status'] ?? 'issued';
        if ($status === 'cancelled') {
            $query->where('i.status', 'cancelled');
        } elseif ($status !== 'all') {
            $query->where(fn ($q) => $q->where('i.status', '!=', 'cancelled')->orWhereNull('i.status'));
        }

        if (!empty($filters['payment_mode']) && $filters['payment_mode'] !== 'all') {
            $query->whereRaw('LOWER(i.payment_mode) = ?', [strtolower($filters['payment_mode'])]);
        }

        if (!empty($window['q'])) {
            $like = '%' . strtolower($window['q']) . '%';
            $query->where(fn ($q) => $q->whereRaw('LOWER(i.invoice_number) LIKE ?', [$like])
                ->orWhereRaw('LOWER(i.customer_name) LIKE ?', [$like])
                ->orWhereRaw('LOWER(i.customer_gstin) LIKE ?', [$like]));
        }

        return $query;
    }
}
