<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;

/** Purchase returns / debit notes to suppliers in the window (till row: PurchaseReturnRow). */
class PurchaseReturnRegisterReport extends SqlTillReport
{
    public function key(): string { return 'purchase-return-register'; }

    public function defaultSort(): array { return ['return_date', 'desc']; }

    protected function columns(): array
    {
        return [
            'debit_note_no' => 'string', 'return_date' => 'date', 'supplier_name' => 'string', 'supplier_gstin' => 'string',
            'original_bill_no' => 'string', 'taxable_value' => 'float', 'cgst_amount' => 'float', 'sgst_amount' => 'float',
            'igst_amount' => 'float', 'total_tax' => 'float', 'grand_total' => 'float', 'return_reason' => 'string',
            'settlement_status' => 'string',
        ];
    }

    protected function defaults(): array { return ['original_bill_no' => '-']; }

    protected function searchColumns(): array { return ['debit_note_no', 'supplier_name', 'original_bill_no']; }

    protected function sums(): array { return ['taxable_value', 'total_tax', 'grand_total']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        return ReportSql::livePurchases('p', $storeId)
            ->whereIn('p.module_key', ReportSql::PURCHASE_RETURN_KEYS)
            ->whereDate('p.invoice_date', '>=', $window['from'])
            ->whereDate('p.invoice_date', '<=', $window['to'])
            ->selectRaw("COALESCE(p.document_number, p.invoice_number) as debit_note_no, p.invoice_date as return_date,
                p.supplier_name, p.supplier_gstin, p.supplier_invoice_no as original_bill_no, p.subtotal as taxable_value,
                p.cgst_total as cgst_amount, p.sgst_total as sgst_amount, p.igst_total as igst_amount,
                p.tax_total as total_tax, p.grand_total, COALESCE(p.notes, p.cancel_reason) as return_reason,
                CASE WHEN COALESCE(p.paid_amount,0) >= COALESCE(p.grand_total,0) - 0.005 THEN 'adjusted' ELSE 'pending' END as settlement_status");
    }
}
