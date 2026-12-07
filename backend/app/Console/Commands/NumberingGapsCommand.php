<?php

namespace App\Console\Commands;

use App\Models\Notification;
use App\Services\DocumentNumbering\GapReporter;
use Illuminate\Console\Command;

/**
 * DOC-009: the daily gap report. Exits non-zero when a sequence has a hole, an
 * unattached number or a duplicate, so a scheduler alert fires without parsing
 * the table.
 */
class NumberingGapsCommand extends Command
{
    protected $signature = 'numbering:gaps
        {--store= : Limit the report to one store id}
        {--alert : Create an owner notification when gaps or duplicates are found}
        {--json : Print the report as JSON}';

    protected $description = 'Report missing, unattached and duplicated document numbers per store series';

    public function handle(GapReporter $gaps): int
    {
        $storeId = $this->option('store');
        $report = $gaps->report(is_numeric($storeId) ? (int) $storeId : null);

        if ($this->option('json')) {
            $this->line(json_encode($report, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
        } else {
            $this->table(
                ['Store', 'Type', 'FY', 'Prefix', 'Range', 'Issued', 'Cancelled', 'Voided', 'Missing', 'Unattached'],
                array_map(fn (array $row) => [
                    $row['store_id'],
                    $row['doc_type'],
                    $row['financial_year'],
                    $row['prefix'],
                    $row['start_number'] . '–' . ($row['next_number'] - 1),
                    $row['issued'],
                    $row['cancelled'],
                    $row['voided'],
                    $row['missing'] === [] ? '—' : implode(', ', $row['missing']),
                    $row['unattached'] === [] ? '—' : implode(', ', $row['unattached']),
                ], $report)
            );
        }

        $holes = array_filter($report, fn (array $row) => $row['missing'] !== [] || $row['unattached'] !== [] || !$row['duplicate_free']);

        if ($holes !== []) {
            if ($this->option('alert')) {
                foreach ($holes as $hole) {
                    Notification::create([
                        'store_id' => $hole['store_id'],
                        'type' => 'numbering_gap',
                        'title' => "Document Numbering Alert: {$hole['doc_type']} ({$hole['financial_year']})",
                        'message' => sprintf(
                            'Missing: %d, Unattached: %d, Duplicate-free: %s',
                            count($hole['missing']),
                            count($hole['unattached']),
                            $hole['duplicate_free'] ? 'yes' : 'no'
                        ),
                    ]);
                }
            }
            $this->error(count($holes) . ' series need attention.');

            return self::FAILURE;
        }

        $this->info('No gaps, duplicates or unattached numbers.');

        return self::SUCCESS;
    }
}
