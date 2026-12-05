<?php

namespace App\Services\DocumentNumbering;

/**
 * T7.2 — the switch is refused, not half-made.
 *
 * The server only takes over a series it can prove is unique, so a store whose
 * legacy book used one serial twice (two counters printing C1-INV-1234 and
 * C2-INV-1234 is the common shape) cannot switch until an owner reconciles the
 * documents. The rows in conflict travel with the exception so the operator sees
 * which documents to fix, not just how many.
 */
class LegacyNumberConflict extends \RuntimeException
{
    /** @param list<array<string, mixed>> $series series holding duplicated serials */
    public function __construct(public readonly int $storeId, public readonly array $series)
    {
        $numbers = [];

        foreach ($series as $row) {
            foreach ($row['duplicates'] as $duplicate) {
                $numbers[] = sprintf('%s/%s serial %d (%s)', $row['doc_type'], $row['financial_year'], $duplicate['serial'], implode(', ', $duplicate['numbers']));
            }
        }

        parent::__construct(
            'Store ' . $storeId . ' has ' . count($numbers) . ' legacy document number(s) used more than once: '
            . implode('; ', array_slice($numbers, 0, 5))
            . (count($numbers) > 5 ? ' …' : '')
        );
    }

    /** @return list<array<string, mixed>> */
    public function rows(): array
    {
        $rows = [];

        foreach ($this->series as $series) {
            foreach ($series['duplicates'] as $duplicate) {
                $rows[] = [
                    'store_id' => $series['store_id'],
                    'doc_type' => $series['doc_type'],
                    'financial_year' => $series['financial_year'],
                    'serial' => $duplicate['serial'],
                    'numbers' => $duplicate['numbers'],
                    'ids' => $duplicate['ids'],
                ];
            }
        }

        return $rows;
    }
}
