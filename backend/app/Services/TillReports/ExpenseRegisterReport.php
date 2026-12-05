<?php

namespace App\Services\TillReports;

use App\Services\Reports\ExpenseRegisterService;

/**
 * Every rupee expensed in the window: manual vouchers and purchase charges
 * posted to expense (till row: ExpenseRegisterRow). Built by the server's
 * ExpenseRegisterService, the same register the admin panel prints.
 */
class ExpenseRegisterReport extends ArrayTillReport
{
    public function key(): string { return 'expense-register'; }

    public function rules(): array
    {
        return [
            'head' => 'nullable|string|max:100',
            'source' => 'nullable|in:all,manual,purchase_charge',
        ];
    }

    public function defaultSort(): array { return ['date', 'desc']; }

    protected function sortKeys(): array
    {
        return ['date', 'head', 'supplier_name', 'purchase_number', 'taxable_amount', 'tax_amount', 'amount'];
    }

    protected function searchColumns(): array { return ['head', 'supplier_name', 'purchase_number', 'expense_number']; }

    protected function sums(): array { return ['taxable_amount', 'tax_amount', 'creditable_tax', 'non_creditable_tax', 'amount']; }

    protected function rows(int $storeId, array $window, array $filters): array
    {
        return app(ExpenseRegisterService::class)->register([
            'from' => $window['from'],
            'to' => $window['to'],
            'store_ids' => [$storeId],
            'head' => $filters['head'] ?? null,
            'source' => $filters['source'] ?? 'all',
        ])['rows'];
    }
}
