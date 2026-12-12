<?php

namespace App\Services\DocumentNumbering;

use App\Exceptions\BusinessRuleException;
use App\Models\DocumentSequenceChange;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\DB;
use Throwable;

/**
 * DOC-002 / DOC-004: reserve a serial inside the transaction that commits the
 * document. The increment and the document roll back together, so a killed or
 * failed save consumes nothing, and the sequence row lock hands out consecutive
 * numbers in commit order.
 */
class NumberAllocator
{
    public function __construct(
        private readonly NumberingSettings $settings,
        private readonly NumberFormatter $formatter,
        private readonly FinancialYearResolver $years,
    ) {
    }

    /**
     * @param array{allow_backdate?:bool,backdate_reason?:string,actor_id?:int} $options
     */
    public function reserve(int $storeId, string $docType, string $documentDate, array $options = []): Allocation
    {
        if (DB::transactionLevel() < 1) {
            throw new \LogicException('A document number must be reserved inside the transaction that commits the document (DOC-002).');
        }

        $type = DocumentTypes::normalize($docType);

        if ($type === null) {
            throw new BusinessRuleException(
                'UNKNOWN_DOCUMENT_TYPE',
                "Unknown document type \"{$docType}\".",
                'DOC-001',
                null,
                'doc_type',
                'Use one of: ' . implode(', ', DocumentTypes::ALL) . '.',
                422
            );
        }

        $date = $this->parseDate($documentDate);
        $financialYear = $this->years->resolve($storeId, $date);

        $this->assertYearOpen($storeId, $financialYear);
        $this->assertGstPeriodOpen($storeId, $date);
        $backdated = $this->assertNotBeforeLast($storeId, $type, $financialYear, $date, $options);

        $this->ensureSequence($storeId, $type, $financialYear);

        $row = DB::table('document_sequences')
            ->where('store_id', $storeId)
            ->where('doc_type', $type)
            ->where('financial_year', $financialYear)
            ->lockForUpdate()
            ->first();

        if ($row === null) {
            throw new \RuntimeException("Document sequence {$storeId}/{$type}/{$financialYear} disappeared.");
        }

        $serial = (int) $row->next_number;
        $number = $this->formatter->render((string) $row->prefix, $serial, (int) $row->padding, (bool) $row->pad_zeros, (string) ($row->suffix ?? ''));
        $this->formatter->assertLength($number);

        $now = now();

        DB::table('document_sequences')->where('id', $row->id)->update([
            'next_number' => $serial + 1,
            'locked_at' => $row->locked_at ?? $now,
            'version' => (int) $row->version + 1,
            'updated_at' => $now,
        ]);

        DB::table('document_numbers')->insert([
            'store_id' => $storeId,
            'doc_type' => $type,
            'financial_year' => $financialYear,
            'serial' => $serial,
            'number' => $number,
            'document_table' => (string) ($options['document_table'] ?? 'pending'),
            'document_id' => (int) ($options['document_id'] ?? 0),
            'document_date' => $date->toDateString(),
            'issued_at' => $now,
            'status' => 'issued',
            'legacy' => false,
            'actor_id' => $options['actor_id'] ?? null,
            'created_at' => $now,
            'updated_at' => $now,
        ]);

        return new Allocation($storeId, $type, $financialYear, $serial, $number, $date->toDateString(), $backdated);
    }

    /** Point the registry row at the document it numbered. */
    public function attach(Allocation $allocation, string $documentTable, int $documentId): void
    {
        DB::table('document_numbers')
            ->where('store_id', $allocation->storeId)
            ->where('doc_type', $allocation->docType)
            ->where('financial_year', $allocation->financialYear)
            ->where('serial', $allocation->serial)
            ->update([
                'document_table' => $documentTable,
                'document_id' => $documentId,
                'updated_at' => now(),
            ]);
    }

    /** DOC-008: the serial stays in the registry, and its status becomes cancelled. */
    public function cancel(int $storeId, string $docType, string $financialYear, string $number): void
    {
        DB::table('document_numbers')
            ->where('store_id', $storeId)
            ->where('doc_type', $docType)
            ->where('financial_year', $financialYear)
            ->where('number', $number)
            ->update(['status' => 'cancelled', 'updated_at' => now()]);
    }

    private function ensureSequence(int $storeId, string $docType, string $financialYear): void
    {
        $exists = DB::table('document_sequences')
            ->where('store_id', $storeId)
            ->where('doc_type', $docType)
            ->where('financial_year', $financialYear)
            ->exists();

        if ($exists) {
            return;
        }

        $series = $this->settings->series($storeId, $docType);
        $now = now();

        $row = [
            'store_id' => $storeId,
            'doc_type' => $docType,
            'financial_year' => $financialYear,
            'prefix' => $this->settings->renderedPrefix($storeId, $docType, $financialYear),
            'padding' => $series['padding'],
            'pad_zeros' => $series['pad_zeros'],
            'start_number' => $series['start'],
            'next_number' => $series['start'],
            'locked_at' => null,
            'version' => 0,
            'created_at' => $now,
            'updated_at' => $now,
        ];

        // A server that has not yet run the suffix migration must still be able to issue numbers.
        if (\Illuminate\Support\Facades\Schema::hasColumn('document_sequences', 'suffix')) {
            $row['suffix'] = $series['suffix'];
        }

        DB::table('document_sequences')->insertOrIgnore($row);
    }

    private function assertYearOpen(int $storeId, string $financialYear): void
    {
        if ($this->years->isLocked($storeId, $financialYear)) {
            throw new BusinessRuleException(
                'FINANCIAL_YEAR_LOCKED',
                "Financial year {$financialYear} is locked; no document can be issued in it.",
                'DOC-006',
                null,
                'document_date',
                'Choose a date in an open financial year, or ask the owner to reopen the year.',
                422,
                ['financial_year' => $financialYear]
            );
        }
    }

    private function assertGstPeriodOpen(int $storeId, CarbonImmutable $date): void
    {
        $locked = DB::table('gst_lock_periods')
            ->where('store_id', $storeId)
            ->where('period_month', $date->format('Y-m'))
            ->where('is_locked', true)
            ->exists();

        if ($locked) {
            throw new BusinessRuleException(
                'GST_PERIOD_LOCKED',
                'The GST period ' . $date->format('Y-m') . ' is locked; no document can be dated in it.',
                'DOC-011',
                null,
                'document_date',
                'Use a date in an open GST period.',
                422,
                ['period_month' => $date->format('Y-m')]
            );
        }
    }

    /**
     * DOC-011: a series never runs backwards on its own. An earlier date is
     * refused unless the caller proves the permission and gives a reason; the
     * override is audited in the same transaction.
     */
    private function assertNotBeforeLast(int $storeId, string $docType, string $financialYear, CarbonImmutable $date, array $options): bool
    {
        $last = DB::table('document_numbers')
            ->where('store_id', $storeId)
            ->where('doc_type', $docType)
            ->where('financial_year', $financialYear)
            ->whereIn('status', ['issued', 'cancelled'])
            ->max('document_date');

        if ($last === null) {
            return false;
        }

        $lastDate = CarbonImmutable::parse($last)->startOfDay();

        if ($date->greaterThanOrEqualTo($lastDate)) {
            return false;
        }

        $reason = trim((string) ($options['backdate_reason'] ?? ''));

        if (empty($options['allow_backdate']) || $reason === '') {
            throw new BusinessRuleException(
                'DATE_BEFORE_LAST_DOCUMENT',
                "This document is dated {$date->toDateString()}, before the last document in the series ({$lastDate->toDateString()}). Numbers always move forward.",
                'DOC-011',
                null,
                'document_date',
                'Use today or a later date, or ask a manager with the back-date permission to override it with a reason.',
                422,
                ['last_document_date' => $lastDate->toDateString(), 'document_date' => $date->toDateString()]
            );
        }

        DocumentSequenceChange::create([
            'store_id' => $storeId,
            'doc_type' => $docType,
            'financial_year' => $financialYear,
            'changed_fields' => [
                'backdate_override' => [
                    'document_date' => $date->toDateString(),
                    'last_document_date' => $lastDate->toDateString(),
                    'reason' => $reason,
                ],
            ],
            'reason' => $reason,
            'actor_id' => $options['actor_id'] ?? null,
            'created_at' => now(),
        ]);

        return true;
    }

    private function parseDate(string $documentDate): CarbonImmutable
    {
        try {
            return CarbonImmutable::parse($documentDate)->startOfDay();
        } catch (Throwable) {
            throw new BusinessRuleException(
                'INVALID_DOCUMENT_DATE',
                "The document date \"{$documentDate}\" is not a valid date.",
                'DOC-011',
                null,
                'document_date',
                'Send a date as YYYY-MM-DD.',
                422
            );
        }
    }
}
