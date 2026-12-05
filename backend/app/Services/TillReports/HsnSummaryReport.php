<?php

namespace App\Services\TillReports;

use App\Http\Controllers\Api\ReportController;

/** HSN-wise outward summary (till row: HsnSummaryRow), from the server's HSN summary. */
class HsnSummaryReport extends ControllerBackedReport
{
    public function key(): string { return 'hsn-summary'; }

    public function defaultSort(): array { return ['hsn_code', 'asc']; }

    protected function sortKeys(): array { return ['hsn_code', 'gst_rate', 'total_qty', 'taxable_value', 'total_value']; }

    protected function searchColumns(): array { return ['hsn_code', 'description']; }

    protected function sums(): array { return ['total_qty', 'taxable_value', 'integrated_tax', 'central_tax', 'state_tax', 'cess_amount', 'total_value']; }

    protected function rows(int $storeId, array $window, array $filters): array
    {
        $body = $this->call(ReportController::class, 'hsnSummary', $storeId, $window);

        return array_map(fn (array $h) => [
            'hsn_code' => (string) $h['hsn_code'],
            'description' => (string) ($h['description'] ?? ''),
            'uqc' => (string) ($h['uqc'] ?? 'NOS'),
            'total_qty' => round((float) $h['total_qty'], 2),
            'total_value' => round((float) $h['taxable_value'] + (float) ($h['total_tax'] ?? 0), 2),
            'taxable_value' => round((float) $h['taxable_value'], 2),
            'gst_rate' => (float) $h['rate'],
            'integrated_tax' => round((float) $h['igst_amount'], 2),
            'central_tax' => round((float) $h['cgst_amount'], 2),
            'state_tax' => round((float) $h['sgst_amount'], 2),
            'cess_amount' => round((float) ($h['cess_amount'] ?? 0), 2),
        ], $body['hsn_records'] ?? []);
    }
}
