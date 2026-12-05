<?php

namespace App\Services\TillReports;

use App\Http\Controllers\Api\ReportController;

/** Tax audit anomalies for the window (till row: the audit's anomaly rows), from the server's tax audit. */
class TaxReconciliationReport extends ControllerBackedReport
{
    public function key(): string { return 'tax-reconciliation'; }

    public function defaultSort(): array { return ['invoice_date', 'desc']; }

    protected function sortKeys(): array { return ['invoice_date', 'invoice_number', 'anomaly_type', 'severity']; }

    protected function searchColumns(): array { return ['invoice_number', 'anomaly_type', 'description']; }

    public function run(int $storeId, array $window, array $filters): array
    {
        $result = parent::run($storeId, $window, $filters);
        $body = $this->lastBody ?? [];
        $result['summary'] = [
            'total_audited' => (int) ($body['total_invoices_audited'] ?? 0),
            'clean_invoices' => (int) ($body['clean_invoices_count'] ?? 0),
            'anomalies_count' => (int) ($body['anomalies_count'] ?? 0),
        ];

        return $result;
    }

    private ?array $lastBody = null;

    protected function rows(int $storeId, array $window, array $filters): array
    {
        $this->lastBody = $this->call(ReportController::class, 'taxReconciliation', $storeId, $window);

        return $this->lastBody['anomalies'] ?? [];
    }
}
