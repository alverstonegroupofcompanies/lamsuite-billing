<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/** Cancelled documents in the window; they keep their numbers (DOC-008). Till row: CancelledBillRow. */
class CancelledBillsReport extends SqlTillReport
{
    public function key(): string { return 'cancelled-bills'; }

    public function defaultSort(): array { return ['invoice_date', 'desc']; }

    protected function columns(): array
    {
        return [
            'invoice_id' => 'string', 'invoice_number' => 'string', 'invoice_date' => 'date',
            'customer_name' => 'string', 'customer_phone' => 'string', 'grand_total' => 'float',
            'payment_mode' => 'string', 'cancel_reason' => 'string', 'cancelled_at' => 'ms', 'user_counter' => 'string',
        ];
    }

    protected function defaults(): array
    {
        return ['customer_name' => 'Counter Customer', 'customer_phone' => '-', 'payment_mode' => 'Cash',
            'cancel_reason' => 'Customer cancelled order', 'user_counter' => 'Main Counter'];
    }

    protected function searchColumns(): array { return ['invoice_number', 'customer_name']; }

    protected function sums(): array { return ['grand_total']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        return DB::table('invoices as i')
            ->where('i.store_id', $storeId)
            ->where('i.status', 'cancelled')
            ->whereDate('i.invoice_date', '>=', $window['from'])
            ->whereDate('i.invoice_date', '<=', $window['to'])
            ->selectRaw('i.id as invoice_id, i.invoice_number, i.invoice_date, i.customer_name, i.customer_phone,
                i.grand_total, i.payment_mode, i.cancel_reason,
                COALESCE(i.cancelled_at, i.updated_at, i.created_at) as cancelled_at, i.counter_code as user_counter');
    }
}
