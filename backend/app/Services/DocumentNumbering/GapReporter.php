<?php

namespace App\Services\DocumentNumbering;

use Illuminate\Support\Facades\DB;

/**
 * DOC-009: no gaps by design. The daily report walks each sequence from its
 * start to its next number and names every serial the registry never recorded,
 * plus the serials that were cancelled or voided, so a hole is never a mystery.
 */
class GapReporter
{
    /** @return list<array<string,mixed>> */
    public function report(?int $storeId = null): array
    {
        $sequences = DB::table('document_sequences')
            ->when($storeId !== null, fn ($q) => $q->where('store_id', $storeId))
            ->orderBy('store_id')
            ->orderBy('doc_type')
            ->orderBy('financial_year')
            ->get();

        $report = [];

        foreach ($sequences as $sequence) {
            $registry = DB::table('document_numbers')
                ->where('store_id', $sequence->store_id)
                ->where('doc_type', $sequence->doc_type)
                ->where('financial_year', $sequence->financial_year)
                ->get(['serial', 'status', 'number', 'document_date', 'document_table', 'document_id']);

            $bySerial = $registry->keyBy('serial');
            $missing = [];
            $unattached = [];

            for ($serial = (int) $sequence->start_number; $serial < (int) $sequence->next_number; $serial++) {
                $row = $bySerial->get($serial);

                if ($row === null) {
                    $missing[] = $serial;
                    continue;
                }

                if ($row->document_table === 'pending' || (int) $row->document_id === 0) {
                    $unattached[] = $serial;
                }
            }

            $report[] = [
                'store_id' => (int) $sequence->store_id,
                'doc_type' => (string) $sequence->doc_type,
                'financial_year' => (string) $sequence->financial_year,
                'prefix' => (string) $sequence->prefix,
                'start_number' => (int) $sequence->start_number,
                'next_number' => (int) $sequence->next_number,
                'issued' => $registry->where('status', 'issued')->count(),
                'cancelled' => $registry->where('status', 'cancelled')->count(),
                'voided' => $registry->where('status', 'voided')->count(),
                'missing' => $missing,
                'unattached' => $unattached,
                'duplicate_free' => $registry->count() === $registry->unique('number')->count(),
            ];
        }

        return $report;
    }

    public function hasHoles(?int $storeId = null): bool
    {
        foreach ($this->report($storeId) as $row) {
            if ($row['missing'] !== [] || $row['unattached'] !== [] || !$row['duplicate_free']) {
                return true;
            }
        }

        return false;
    }
}
