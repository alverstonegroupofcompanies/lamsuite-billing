<?php

namespace App\Services\DocumentNumbering;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * T7.1 — what a store has already numbered, read before anything switches.
 *
 * A printed bill keeps its number, so the server's continuous series has to start
 * above every number this store's tills may still have printed: the documents on
 * file, the blocks a counter leased but never filled, and whatever the new
 * registry already issued. This reads all three and answers per (document type,
 * financial year). It never writes — the operator runs it on a live store, and
 * `LegacyNumberMigrator` is the only thing that switches a series.
 */
class LegacyNumberSurvey
{
    /**
     * Where each type kept its number before the switch. A source whose table or
     * columns are absent (an older install, a module this store never used) is
     * skipped rather than guessed at.
     *
     * `unkeyed` marks sources where a row with no `module_key` belongs to this
     * type: the sales and purchase books predate the key, so their unlabelled rows
     * must still be seen — an unnoticed number is a reissued number.
     *
     * @var array<string, array<string, mixed>>
     */
    private const SOURCES = [
        DocumentTypes::SALES_INVOICE => [
            'table' => 'invoices', 'number' => 'invoice_number', 'date' => 'invoice_date', 'store' => 'store_id',
            'modules' => ['invoice', 'pos', 'sales', 'proforma'], 'unkeyed' => true,
        ],
        DocumentTypes::SALES_RETURN => [
            'table' => 'invoices', 'number' => 'invoice_number', 'date' => 'invoice_date', 'store' => 'store_id',
            'modules' => ['credit_note', 'return'], 'unkeyed' => false,
        ],
        DocumentTypes::QUOTATION => [
            'table' => 'invoices', 'number' => 'invoice_number', 'date' => 'invoice_date', 'store' => 'store_id',
            'modules' => ['quotation', 'estimate'], 'unkeyed' => false,
        ],
        DocumentTypes::PURCHASE_BILL => [
            'table' => 'purchases', 'number' => 'invoice_number', 'date' => 'invoice_date', 'store' => 'store_id',
            'modules' => ['purchase', 'inward', 'grn'], 'unkeyed' => true,
        ],
        DocumentTypes::PURCHASE_RETURN => [
            'table' => 'purchases', 'number' => 'invoice_number', 'date' => 'invoice_date', 'store' => 'store_id',
            'modules' => ['purchase_return', 'debit_note'], 'unkeyed' => false,
        ],
        DocumentTypes::CUSTOMER_RECEIPT => [
            'table' => 'customer_payments', 'number' => 'document_number', 'date' => 'payment_date', 'store' => 'store_id',
            'modules' => null, 'unkeyed' => false,
        ],
        DocumentTypes::SUPPLIER_PAYMENT => [
            'table' => 'supplier_payments', 'number' => 'document_number', 'date' => 'payment_date', 'store' => 'store_id',
            'modules' => null, 'unkeyed' => false,
        ],
        DocumentTypes::STOCK_ADJUSTMENT => [
            'table' => 'stock_adjustment_documents', 'number' => 'document_number', 'date' => 'document_date', 'store' => 'store_id',
            'modules' => null, 'unkeyed' => false,
        ],
        DocumentTypes::STOCK_TRANSFER => [
            'table' => 'stock_transfers', 'number' => 'transfer_number', 'date' => 'created_at', 'store' => 'from_store_id',
            'modules' => null, 'unkeyed' => false,
        ],
    ];

    /** A till-issued marker is not a book number: it is counted, never followed. */
    private const PROVISIONAL_PATTERN = '/^(TEMP|TMP|OFFLINE|WAITING|PENDING)/i';

    public function __construct(
        private readonly NumberingSettings $settings,
        private readonly FinancialYearResolver $years,
    ) {
    }

    /** @return list<array<string, mixed>> one row per (type, financial year) with history */
    public function report(int $storeId): array
    {
        $rows = [];

        foreach (array_keys(self::SOURCES) as $type) {
            foreach ($this->series($storeId, $type) as $row) {
                $rows[] = $row;
            }
        }

        return $rows;
    }

    /**
     * Every legacy number the store has, flattened for the migration to file.
     * Provisional markers and numbers with no digits at all are left out: neither
     * is a book serial, and the report counts them instead.
     *
     * @return list<array<string, mixed>>
     */
    public function documents(int $storeId): array
    {
        $documents = [];

        foreach (array_keys(self::SOURCES) as $type) {
            foreach ($this->sourceRows($storeId, $type) as $document) {
                if ($document['provisional'] || $document['serial'] === null) {
                    continue;
                }

                $documents[] = $document;
            }
        }

        return $documents;
    }

    /** True when two documents in one series claim the same serial (T7.2). */
    public function hasDuplicates(int $storeId): bool
    {
        foreach ($this->report($storeId) as $row) {
            if ($row['duplicates'] !== []) {
                return true;
            }
        }

        return false;
    }

    /** @return list<array<string, mixed>> */
    private function series(int $storeId, string $type): array
    {
        /** @var array<string, array<string, mixed>> $byYear */
        $byYear = [];

        foreach ($this->sourceRows($storeId, $type) as $document) {
            $year = $document['financial_year'];
            $row = $byYear[$year] ?? $this->blank($storeId, $type, $year);
            $row['documents']++;

            if ($document['provisional']) {
                $row['provisional'][] = ['number' => $document['number'], 'id' => $document['document_id']];
            } elseif ($document['serial'] === null) {
                $row['unnumbered']++;
                $row['unreadable'][] = ['number' => $document['number'], 'id' => $document['document_id']];
            } else {
                $row['highest_serial'] = max((int) $row['highest_serial'], $document['serial']);
                $row['by_serial'][$document['serial']]['numbers'][$document['number']][] = $document['document_id'];
                $row['by_serial'][$document['serial']]['ids'][] = $document['document_id'];
            }

            $byYear[$year] = $row;
        }

        foreach ($this->leasedAhead($storeId, $type) as $year => $leased) {
            $byYear[$year] ??= $this->blank($storeId, $type, $year);
            $byYear[$year]['leased_ahead'] = $leased;
        }

        foreach ($this->registryAhead($storeId, $type) as $year => $issued) {
            $byYear[$year] ??= $this->blank($storeId, $type, $year);
            $byYear[$year]['registry_issued'] = $issued;
        }

        $rows = [];

        foreach ($byYear as $year => $row) {
            foreach ($row['by_serial'] as $serial => $claim) {
                if (count($claim['ids']) > 1) {
                    $row['duplicates'][] = [
                        'serial' => (int) $serial,
                        'number' => (string) array_key_first($claim['numbers']),
                        'numbers' => array_keys($claim['numbers']),
                        'ids' => array_values($claim['ids']),
                    ];
                }
            }

            usort($row['duplicates'], fn (array $a, array $b) => $a['serial'] <=> $b['serial']);

            $configured = $this->settings->series($storeId, $type);
            $row['proposed_start'] = 1 + max(
                (int) $row['highest_serial'],
                (int) $row['leased_ahead'],
                (int) $row['registry_issued'],
                (int) $configured['start'] - 1,
            );

            unset($row['by_serial']);
            $rows[] = $row;
        }

        usort($rows, fn (array $a, array $b) => strcmp((string) $a['financial_year'], (string) $b['financial_year']));

        return $rows;
    }

    /**
     * The numbers one legacy source holds for this type.
     *
     * @return list<array<string, mixed>>
     */
    private function sourceRows(int $storeId, string $type): array
    {
        $source = self::SOURCES[$type];

        if (!Schema::hasTable($source['table'])
            || !Schema::hasColumn($source['table'], $source['number'])
            || !Schema::hasColumn($source['table'], $source['date'])) {
            return [];
        }

        $columns = ['id', $source['number'] . ' as number', $source['date'] . ' as dated'];

        if ($source['date'] !== 'created_at') {
            $columns[] = 'created_at';
        }

        if (Schema::hasColumn($source['table'], 'status')) {
            $columns[] = 'status';
        }

        $query = DB::table($source['table'])
            ->where($source['store'], $storeId)
            ->whereNotNull($source['number'])
            ->orderBy('id');

        if ($source['modules'] !== null && Schema::hasColumn($source['table'], 'module_key')) {
            $modules = $source['modules'];
            $unkeyed = $source['unkeyed'];

            $query->where(function ($clause) use ($modules, $unkeyed) {
                $clause->whereIn(DB::raw('lower(module_key)'), $modules);

                if ($unkeyed) {
                    $clause->orWhereNull('module_key')->orWhere('module_key', '');
                }
            });
        }

        $documents = [];

        foreach ($query->get($columns) as $document) {
            $number = trim((string) $document->number);

            if ($number === '') {
                continue;
            }

            $documents[] = [
                'doc_type' => $type,
                'financial_year' => $this->years->resolve($storeId, $this->dateOf($document)),
                'number' => $number,
                'serial' => $this->serialOf($number),
                'provisional' => preg_match(self::PROVISIONAL_PATTERN, $number) === 1,
                'document_table' => $source['table'],
                'document_id' => (int) $document->id,
                'document_date' => $this->dateOf($document),
                'status' => $this->statusOf($document->status ?? null),
            ];
        }

        return $documents;
    }

    /** @return array<string, mixed> */
    private function blank(int $storeId, string $type, string $year): array
    {
        $configured = $this->settings->series($storeId, $type);

        return [
            'store_id' => $storeId,
            'doc_type' => $type,
            'financial_year' => $year,
            'prefix' => $this->settings->renderedPrefix($storeId, $type, $year),
            'padding' => (int) $configured['padding'],
            'pad_zeros' => (bool) $configured['pad_zeros'],
            'documents' => 0,
            'highest_serial' => 0,
            'leased_ahead' => 0,
            'registry_issued' => 0,
            'proposed_start' => (int) $configured['start'],
            'duplicates' => [],
            'unnumbered' => 0,
            'unreadable' => [],
            'provisional' => [],
            'by_serial' => [],
        ];
    }

    /**
     * The highest serial a leased block could still print. A block handed out and
     * never used is a number the store may already have on paper, so the new
     * series starts above it.
     *
     * @return array<string, int> by financial year
     */
    private function leasedAhead(int $storeId, string $type): array
    {
        if (!Schema::hasTable('counter_sequences')) {
            return [];
        }

        $columns = ['financial_year', 'next_number'];

        if (Schema::hasColumn('counter_sequences', 'range_end')) {
            $columns[] = 'range_end';
        }

        $rows = DB::table('counter_sequences')
            ->where('store_id', $storeId)
            ->whereIn('doc_type', $this->leaseAliases($type))
            ->get($columns);

        $ahead = [];

        foreach ($rows as $lease) {
            $printed = max((int) $lease->next_number - 1, (int) ($lease->range_end ?? 0));
            $year = FinancialYearResolver::normalizeCode((string) $lease->financial_year);
            $ahead[$year] = max($ahead[$year] ?? 0, $printed);
        }

        return $ahead;
    }

    /** @return array<string, int> the highest serial the registry already holds, by year */
    private function registryAhead(int $storeId, string $type): array
    {
        if (!Schema::hasTable('document_sequences')) {
            return [];
        }

        $rows = DB::table('document_sequences')
            ->where('store_id', $storeId)
            ->where('doc_type', $type)
            ->get(['financial_year', 'next_number']);

        $ahead = [];

        foreach ($rows as $sequence) {
            $year = FinancialYearResolver::normalizeCode((string) $sequence->financial_year);
            $ahead[$year] = max($ahead[$year] ?? 0, (int) $sequence->next_number - 1);
        }

        return $ahead;
    }

    /** The spellings a till used for this type in `counter_sequences.doc_type`. */
    private function leaseAliases(string $type): array
    {
        return array_values(array_unique(array_merge(
            [$type],
            array_keys(array_filter(DocumentTypes::ALIASES, fn (string $alias): bool => $alias === $type)),
        )));
    }

    /** A row with no usable date belongs to the year it was created in. */
    private function dateOf(object $document): string
    {
        $dated = trim((string) $document->dated);

        if ($dated !== '') {
            return substr($dated, 0, 10);
        }

        return substr((string) ($document->created_at ?? now()->toDateString()), 0, 10);
    }

    /** A cancelled legacy document stays cancelled in the registry. */
    private function statusOf(mixed $status): string
    {
        return match (strtolower(trim((string) $status))) {
            'cancelled', 'cancel', 'void', 'voided' => 'cancelled',
            default => 'issued',
        };
    }

    /** The trailing digit run: INV-0042, INV/2026-27/42 and 42 all read 42. */
    private function serialOf(string $number): ?int
    {
        return preg_match('/(\d+)\s*$/D', $number, $match) === 1 ? (int) $match[1] : null;
    }
}
