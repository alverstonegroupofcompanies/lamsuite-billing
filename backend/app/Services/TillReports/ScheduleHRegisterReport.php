<?php

namespace App\Services\TillReports;

use App\Support\RestrictedDrugResolver;
use Illuminate\Support\Facades\DB;

/**
 * Restricted-drug (Schedule H/H1/X) register for the window (till row:
 * ScheduleHRow). The restricted list is RestrictedDrugResolver's, the same
 * list the billing gate and the admin register use.
 */
class ScheduleHRegisterReport extends ArrayTillReport
{
    public function key(): string { return 'schedule-h-register'; }

    public function defaultSort(): array { return ['invoice_date', 'desc']; }

    protected function sortKeys(): array { return ['invoice_date', 'invoice_number', 'product_name', 'doctor_name', 'qty', 'total_amount']; }

    protected function searchColumns(): array { return ['invoice_number', 'product_name', 'doctor_name', 'patient_name', 'batch_no']; }

    protected function sums(): array { return ['qty', 'total_amount']; }

    protected function rows(int $storeId, array $window, array $filters): array
    {
        $restricted = RestrictedDrugResolver::restrictedProducts($storeId);
        if ($restricted === []) {
            return [];
        }

        $items = ReportSql::liveInvoices('i', $storeId, $window)
            ->join('invoice_items as ii', 'ii.invoice_id', '=', 'i.id')
            ->whereIn('ii.product_id', array_keys($restricted))
            ->orderBy('i.invoice_date')->orderBy('i.id')->orderBy('ii.id')
            ->get(['i.id as invoice_id', 'i.invoice_date', 'i.invoice_number', 'i.module_key', 'i.doctor_name', 'i.doctor_reg_no',
                'i.patient_name', 'i.customer_name', 'i.pharmacist_id', 'i.pharmacist_name', 'i.pharmacist_reg_no',
                'i.pharmacist_confirmed_at', 'ii.product_id', 'ii.product_name', 'ii.batch_no', 'ii.expiry_date', 'ii.qty',
                'ii.total_amount']);

        return $items->map(function ($r) use ($restricted) {
            $isReturn = in_array($r->module_key, ReportSql::RETURN_KEYS, true);
            $sign = $isReturn ? -1 : 1;

            return [
                'invoice_id' => (string) $r->invoice_id,
                'invoice_date' => substr((string) $r->invoice_date, 0, 10),
                'invoice_number' => (string) $r->invoice_number,
                'is_return' => $isReturn,
                'doctor_name' => (string) ($r->doctor_name ?? ''),
                'doctor_reg_no' => (string) ($r->doctor_reg_no ?? ''),
                'patient_name' => (string) ($r->patient_name ?: $r->customer_name ?: ''),
                'product_name' => (string) $r->product_name,
                'schedule_code' => $restricted[(int) $r->product_id],
                'batch_no' => (string) ($r->batch_no ?? ''),
                'expiry_date' => substr((string) ($r->expiry_date ?? ''), 0, 10),
                'qty' => round($sign * (float) $r->qty, 2),
                'total_amount' => round($sign * (float) $r->total_amount, 2),
                'pharmacist_name' => (string) ($r->pharmacist_name ?? ''),
                'pharmacist_reg_no' => (string) ($r->pharmacist_reg_no ?? ''),
                'pharmacist_confirmed_at' => $r->pharmacist_confirmed_at ? (int) (strtotime((string) $r->pharmacist_confirmed_at) * 1000) : 0,
                'unconfirmed' => $r->pharmacist_id === null && $r->pharmacist_name === null,
            ];
        })->all();
    }
}
