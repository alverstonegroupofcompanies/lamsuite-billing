<?php

namespace App\Console\Commands;

use App\Models\Store;
use App\Services\DocumentNumbering\LegacyNumberSurvey;
use Illuminate\Console\Command;

/**
 * T7.1 — the read-only survey the migration is planned from.
 *
 * It answers, per series, the highest number the store already has on file and
 * the serial a server-owned series would have to start at so nothing printed is
 * reissued. It writes nothing: an operator runs this on a live store before the
 * cutover window. A duplicated legacy number means the two documents must be
 * reconciled by hand first, so the command exits non-zero on that alone.
 */
class NumberingDryRunCommand extends Command
{
    protected $signature = 'numbering:dry-run
        {--store= : Survey one store id (default: every active store)}
        {--json : Print the survey as JSON}
        {--out= : Also write the survey to this file path}';

    protected $description = 'Report legacy document numbers and the proposed server start, without writing';

    public function handle(LegacyNumberSurvey $survey): int
    {
        $storeId = $this->option('store');

        if ($storeId !== null && !is_numeric($storeId)) {
            $this->error('--store must be a store id.');

            return self::FAILURE;
        }

        $stores = $storeId !== null
            ? Store::where('id', (int) $storeId)->get()
            : Store::where('is_active', true)->orderBy('id')->get();

        if ($stores->isEmpty()) {
            $this->error('No store matches the request.');

            return self::FAILURE;
        }

        $series = [];
        $blocked = [];

        foreach ($stores as $store) {
            $rows = $survey->report((int) $store->id);
            $series = array_merge($series, $rows);

            foreach ($rows as $row) {
                if ($row['duplicates'] !== []) {
                    $blocked[] = sprintf(
                        'store %d %s/%s: %s',
                        $store->id,
                        $row['doc_type'],
                        $row['financial_year'],
                        implode(', ', array_map(
                            fn (array $dup) => $dup['number'] . ' (' . count($dup['ids']) . ' documents)',
                            $row['duplicates'],
                        )),
                    );
                }
            }
        }

        if ($this->option('out')) {
            $this->writeFile((string) $this->option('out'), $storeId, $series, $blocked);
        }

        if ($this->option('json')) {
            $this->line(json_encode($this->payload($storeId, $series, $blocked), JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
        } else {
            $this->table(
                ['Store', 'Type', 'FY', 'Prefix', 'Docs', 'Highest', 'Leased ahead', 'Registry', 'Proposed start', 'Unnumbered', 'Provisional'],
                array_map(fn (array $row) => [
                    $row['store_id'],
                    $row['doc_type'],
                    $row['financial_year'],
                    $row['prefix'],
                    $row['documents'],
                    $row['highest_serial'] ?: '—',
                    $row['leased_ahead'] ?: '—',
                    $row['registry_issued'] ?: '—',
                    $row['proposed_start'],
                    $row['unnumbered'] ?: '—',
                    count($row['provisional']) ?: '—',
                ], $series)
            );
        }

        if ($blocked !== []) {
            $this->error(count($blocked) . ' series cannot switch: a number is already used twice.');
            $this->line(implode("\n", $blocked));
            $this->line('Reconcile those documents, then run this again before numbering:migrate.');

            return self::FAILURE;
        }

        if ($series === []) {
            $this->warn('No legacy documents found; the series can start at their configured first number.');

            return self::SUCCESS;
        }

        $this->info(count($series) . ' series surveyed. Nothing was written — numbering:migrate is a separate step.');

        return self::SUCCESS;
    }

    /** @param list<array<string, mixed>> $series @param list<string> $blocked */
    private function payload(?string $storeId, array $series, array $blocked): array
    {
        return [
            'store_id' => $storeId === null ? null : (int) $storeId,
            'generated_at' => now()->toIso8601String(),
            'wrote' => false,
            'series' => $series,
            'duplicate_free' => $blocked === [],
            'blockers' => $blocked,
        ];
    }

    /** @param list<array<string, mixed>> $series @param list<string> $blocked */
    private function writeFile(string $path, ?string $storeId, array $series, array $blocked): void
    {
        file_put_contents($path, json_encode($this->payload($storeId, $series, $blocked), JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));

        $this->comment("Survey written to {$path} (read-only: no sequence was touched).");
    }
}
