<?php

namespace App\Services\DocumentNumbering;

use App\Models\DocumentSequenceChange;
use App\Services\Sync\OfflineFlushGate;
use App\Services\Sync\OfflineWorkOutstanding;
use Illuminate\Support\Facades\DB;

/**
 * T7.3 — the one-time handover of a store's numbering to the server.
 *
 * Two writes, in one transaction per store: every legacy number already printed is
 * filed in the registry as `legacy` with its original text (a paper copy cannot be
 * renamed), and each (type, financial year) series is created — or raised — so the
 * next number the server issues sits above every serial the store has used. A
 * clash aborts the whole store, so a till is never left half-switched.
 */
class LegacyNumberMigrator
{
    private const TOOL = 'numbering:migrate';

    public function __construct(
        private readonly LegacyNumberSurvey $survey,
        private readonly NumberingSettings $settings,
        private readonly OfflineFlushGate $flushGate,
    ) {
    }

    /**
     * @return array<string, mixed> the proof report: per series, count, min, max,
     *                             duplicates and the number the server issues next
     *
     * @throws LegacyNumberConflict when a legacy serial is used more than once
     */
    public function migrate(int $storeId, bool $apply): array
    {
        $report = $this->survey->report($storeId);

        $conflicts = array_values(array_filter($report, fn (array $row) => $row['duplicates'] !== []));

        if ($conflicts !== []) {
            throw new LegacyNumberConflict($storeId, $conflicts);
        }

        $documents = $this->survey->documents($storeId);

        if (!$apply) {
            return $this->proof($storeId, $report, $documents, issued: null);
        }

        // T7.4: a store that still owes work can still produce legacy documents, so
        // the switch waits until the flush check comes back clean.
        $outstanding = $this->flushGate->unresolved($storeId);

        if ($outstanding !== []) {
            throw new OfflineWorkOutstanding($storeId, $outstanding);
        }

        return DB::transaction(function () use ($storeId, $report, $documents) {
            $this->fileLegacyNumbers($storeId, $documents);
            $this->openSeries($storeId, $report);
            $this->assertFiled($storeId, $documents);

            return $this->proof($storeId, $report, $documents, issued: true);
        });
    }

    /** @param list<array<string, mixed>> $documents */
    private function fileLegacyNumbers(int $storeId, array $documents): void
    {
        $now = now();

        foreach (array_chunk($documents, 200) as $chunk) {
            $rows = array_map(fn (array $document) => [
                'store_id' => $storeId,
                'doc_type' => $document['doc_type'],
                'financial_year' => $document['financial_year'],
                'serial' => $document['serial'],
                'number' => $document['number'],
                'document_table' => $document['document_table'],
                'document_id' => $document['document_id'],
                'document_date' => $document['document_date'],
                'issued_at' => $document['document_date'] . ' 00:00:00',
                'status' => $document['status'],
                'legacy' => true,
                'actor_id' => null,
                'created_at' => $now,
                'updated_at' => $now,
            ], $chunk);

            // Keyed by (store, type, year, number): a retry files what is missing
            // and leaves the rows the first pass already wrote alone.
            DB::table('document_numbers')->insertOrIgnore($rows);
        }
    }

    /** @param list<array<string, mixed>> $report */
    private function openSeries(int $storeId, array $report): void
    {
        $now = now();

        foreach ($report as $series) {
            $existing = DB::table('document_sequences')
                ->where('store_id', $storeId)
                ->where('doc_type', $series['doc_type'])
                ->where('financial_year', $series['financial_year'])
                ->first();

            if ($existing === null) {
                $configured = $this->settings->series($storeId, $series['doc_type']);

                DB::table('document_sequences')->insert([
                    'store_id' => $storeId,
                    'doc_type' => $series['doc_type'],
                    'financial_year' => $series['financial_year'],
                    'prefix' => $series['prefix'],
                    'padding' => $configured['padding'],
                    'pad_zeros' => $configured['pad_zeros'],
                    'start_number' => $series['proposed_start'],
                    'next_number' => $series['proposed_start'],
                    'locked_at' => null,
                    'version' => 0,
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);

                continue;
            }

            if ((int) $existing->next_number >= (int) $series['proposed_start']) {
                continue;
            }

            DB::table('document_sequences')->where('id', $existing->id)->update([
                'next_number' => $series['proposed_start'],
                'version' => (int) $existing->version + 1,
                'updated_at' => $now,
            ]);

            DocumentSequenceChange::create([
                'store_id' => $storeId,
                'doc_type' => $series['doc_type'],
                'financial_year' => $series['financial_year'],
                'changed_fields' => [
                    'next_number' => ['from' => (int) $existing->next_number, 'to' => (int) $series['proposed_start']],
                ],
                'reason' => 'legacy numbers found above the series during numbering:migrate',
                'actor_id' => null,
                'created_at' => $now,
            ]);
        }
    }

    /**
     * The switch is only good if the registry holds every legacy number it was
     * shown; anything else would let a printed serial be issued again.
     *
     * @param list<array<string, mixed>> $documents
     */
    private function assertFiled(int $storeId, array $documents): void
    {
        $expected = [];

        foreach ($documents as $document) {
            $expected[$document['doc_type'] . '|' . $document['financial_year']][] = (int) $document['serial'];
        }

        foreach ($expected as $key => $serials) {
            [$type, $year] = explode('|', $key);

            $filed = DB::table('document_numbers')
                ->where('store_id', $storeId)
                ->where('doc_type', $type)
                ->where('financial_year', $year)
                ->whereIn('serial', array_unique($serials))
                ->count();

            if ($filed < count(array_unique($serials))) {
                throw new LegacyNumberConflict($storeId, [[
                    'store_id' => $storeId,
                    'doc_type' => $type,
                    'financial_year' => $year,
                    'duplicates' => [[
                        'serial' => 0,
                        'numbers' => ['the registry refused ' . (count($serials) - $filed) . ' legacy number(s)'],
                        'ids' => [],
                    ]],
                ]]);
            }
        }
    }

    /** @param list<array<string, mixed>> $report @param list<array<string, mixed>> $documents */
    private function proof(int $storeId, array $report, array $documents, ?bool $issued): array
    {
        $series = [];

        foreach ($report as $row) {
            $held = DB::table('document_numbers')
                ->where('store_id', $storeId)
                ->where('doc_type', $row['doc_type'])
                ->where('financial_year', $row['financial_year']);

            $count = (clone $held)->count();
            $min = (clone $held)->min('serial');
            $max = (clone $held)->max('serial');
            $distinct = (clone $held)->distinct()->count('serial');

            $next = DB::table('document_sequences')
                ->where('store_id', $storeId)
                ->where('doc_type', $row['doc_type'])
                ->where('financial_year', $row['financial_year'])
                ->value('next_number');

            $series[] = [
                'store_id' => $storeId,
                'doc_type' => $row['doc_type'],
                'financial_year' => $row['financial_year'],
                'prefix' => $row['prefix'],
                'count' => $count,
                'min_serial' => $min === null ? null : (int) $min,
                'max_serial' => $max === null ? null : (int) $max,
                'duplicates' => $count - $distinct,
                'unnumbered' => $row['unnumbered'],
                'provisional' => count($row['provisional']),
                'proposed_start' => $row['proposed_start'],
                'next_number' => $next === null ? null : (int) $next,
            ];
        }

        return [
            'store_id' => $storeId,
            'tool' => self::TOOL,
            'generated_at' => now()->toIso8601String(),
            'applied' => $issued === true,
            'legacy_rows' => count($documents),
            'duplicate_free' => true,
            'series' => $series,
        ];
    }

    private function storeOf(array $document): int
    {
        return (int) ($document['store_id'] ?? 0);
    }
}
