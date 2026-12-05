<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/** Prescriptions per doctor in the window (till row: DoctorPrescriptionRow). Bills without a doctor are left out. */
class DoctorPrescriptionReport extends SqlTillReport
{
    public function key(): string { return 'doctor-prescription-report'; }

    public function defaultSort(): array { return ['total_value', 'desc']; }

    protected function columns(): array
    {
        return [
            'doctor_name' => 'string', 'doctor_reg_no' => 'string', 'prescription_count' => 'int',
            'patient_count' => 'int', 'total_units_dispensed' => 'float', 'total_value' => 'float',
            'avg_prescription_value' => 'float',
        ];
    }

    protected function searchColumns(): array { return ['doctor_name', 'doctor_reg_no']; }

    protected function sums(): array { return ['prescription_count', 'total_units_dispensed', 'total_value']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $units = DB::table('invoice_items')->groupBy('invoice_id')->selectRaw('invoice_id, SUM(COALESCE(qty,0)) as units');

        return ReportSql::liveInvoices('i', $storeId, $window)
            ->where('i.module_key', 'invoice')
            ->whereNotNull('i.doctor_name')->where('i.doctor_name', '<>', '')
            ->leftJoinSub($units, 'u', 'u.invoice_id', '=', 'i.id')
            ->selectRaw("i.doctor_name, MAX(i.doctor_reg_no) as doctor_reg_no, COUNT(*) as prescription_count,
                COUNT(DISTINCT COALESCE(NULLIF(i.patient_name,''), NULLIF(i.customer_phone,''), i.customer_name)) as patient_count,
                SUM(COALESCE(u.units,0)) as total_units_dispensed, SUM(COALESCE(i.grand_total,0)) as total_value,
                SUM(COALESCE(i.grand_total,0)) / COUNT(*) as avg_prescription_value")
            ->groupBy('i.doctor_name');
    }
}
