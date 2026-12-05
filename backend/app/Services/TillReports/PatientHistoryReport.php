<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;

/** What each patient was dispensed in the window, line by line (till row: PatientHistoryRow). */
class PatientHistoryReport extends SqlTillReport
{
    public function key(): string { return 'patient-history'; }

    public function rules(): array { return ['patient' => 'nullable|string|max:100']; }

    public function defaultSort(): array { return ['date', 'desc']; }

    protected function columns(): array
    {
        return [
            'date' => 'date', 'patient_name' => 'string', 'phone' => 'string', 'product_name' => 'string',
            'batch_no' => 'string', 'expiry_date' => 'date', 'qty' => 'float', 'doctor_name' => 'string',
            'invoice_number' => 'string', 'amount' => 'float',
        ];
    }

    protected function defaults(): array { return ['phone' => '-', 'doctor_name' => '-']; }

    protected function searchColumns(): array { return ['patient_name', 'phone', 'product_name', 'invoice_number']; }

    protected function sums(): array { return ['qty', 'amount']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $patient = "COALESCE(NULLIF(i.patient_name,''), i.customer_name)";

        $query = ReportSql::liveInvoices('i', $storeId, $window)
            ->where('i.module_key', 'invoice')
            ->join('invoice_items as ii', 'ii.invoice_id', '=', 'i.id')
            ->whereRaw("{$patient} IS NOT NULL AND {$patient} <> ''")
            ->selectRaw("i.invoice_date as date, {$patient} as patient_name, i.customer_phone as phone, ii.product_name,
                ii.batch_no, ii.expiry_date, ii.qty, i.doctor_name, i.invoice_number, ii.total_amount as amount");

        if (!empty($filters['patient'])) {
            $like = '%' . mb_strtolower($filters['patient']) . '%';
            $query->where(fn ($q) => $q->whereRaw("LOWER({$patient}) LIKE ?", [$like])->orWhereRaw('LOWER(i.customer_phone) LIKE ?', [$like]));
        }

        return $query;
    }
}
