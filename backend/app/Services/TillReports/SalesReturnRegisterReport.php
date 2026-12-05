<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/** Sales returns / credit notes in the window (till row: SalesReturnRow). */
class SalesReturnRegisterReport extends SqlTillReport
{
    public function key(): string { return 'sales-return-register'; }

    public function defaultSort(): array { return ['return_date', 'desc']; }

    protected function columns(): array
    {
        return [
            'return_id' => 'string', 'return_number' => 'string', 'return_date' => 'date',
            'original_invoice_number' => 'string', 'customer_name' => 'string', 'customer_phone' => 'string',
            'return_reason' => 'string', 'items_count' => 'int', 'subtotal' => 'float', 'tax_total' => 'float',
            'refund_amount' => 'float', 'payment_mode' => 'string',
        ];
    }

    protected function defaults(): array
    {
        return ['original_invoice_number' => '-', 'customer_name' => 'Counter Customer', 'customer_phone' => '-',
            'return_reason' => 'Customer Returned Product', 'payment_mode' => 'Cash'];
    }

    protected function searchColumns(): array { return ['return_number', 'customer_name', 'original_invoice_number']; }

    protected function sums(): array { return ['subtotal', 'tax_total', 'refund_amount']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $items = DB::table('invoice_items')->selectRaw('invoice_id, COUNT(*) as n')->groupBy('invoice_id');

        return ReportSql::liveInvoices('i', $storeId, $window)
            ->whereIn('i.module_key', ReportSql::RETURN_KEYS)
            ->leftJoinSub($items, 'it', 'it.invoice_id', '=', 'i.id')
            ->selectRaw("i.id as return_id, i.invoice_number as return_number, i.invoice_date as return_date,
                i.original_invoice_number, i.customer_name, i.customer_phone, i.cancel_reason as return_reason,
                COALESCE(it.n, 0) as items_count,
                COALESCE(NULLIF(i.subtotal, 0), COALESCE(i.grand_total,0) - COALESCE(i.tax_total,0)) as subtotal,
                COALESCE(i.tax_total, 0) as tax_total, COALESCE(i.grand_total, 0) as refund_amount, i.payment_mode");
    }
}
