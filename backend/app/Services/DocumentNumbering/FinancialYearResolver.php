<?php

namespace App\Services\DocumentNumbering;

use App\Models\FinancialYear;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;

/**
 * DOC-006 / DOC-011: a document's financial year is decided by its date in the
 * store's time zone. An explicit `financial_years` row wins; otherwise the
 * store's configured start date (default 1 April) derives the code.
 */
class FinancialYearResolver
{
    public function __construct(private readonly NumberingSettings $settings)
    {
    }

    public function resolve(int $storeId, CarbonInterface|string $date): string
    {
        $day = $this->day($date);

        $row = FinancialYear::query()
            ->where('store_id', $storeId)
            ->whereDate('start_date', '<=', $day->toDateString())
            ->whereDate('end_date', '>=', $day->toDateString())
            ->first();

        if ($row) {
            return self::normalizeCode((string) $row->year_code);
        }

        [$month, $dayOfMonth] = $this->settings->financialYearStart($storeId);
        $afterStart = $day->month > $month || ($day->month === $month && $day->day >= $dayOfMonth);
        $startYear = $afterStart ? $day->year : $day->year - 1;

        return $startYear . '-' . substr((string) ($startYear + 1), -2);
    }

    /** True when the store has locked the year that contains this date. */
    public function isLocked(int $storeId, string $financialYear): bool
    {
        return FinancialYear::query()
            ->where('store_id', $storeId)
            ->where('is_locked', true)
            ->get()
            ->contains(fn (FinancialYear $row) => self::normalizeCode((string) $row->year_code) === $financialYear);
    }

    public function startOf(int $storeId, string $financialYear): ?CarbonImmutable
    {
        $row = FinancialYear::query()
            ->where('store_id', $storeId)
            ->get()
            ->first(fn (FinancialYear $row) => self::normalizeCode((string) $row->year_code) === $financialYear);

        return $row ? CarbonImmutable::instance($row->start_date) : null;
    }

    public static function normalizeCode(string $code): string
    {
        $code = trim($code);

        if (preg_match('#^(\d{4})\s*[-/]\s*(\d{2}|\d{4})$#', $code, $m)) {
            return $m[1] . '-' . substr($m[2], -2);
        }

        return $code;
    }

    private function day(CarbonInterface|string $date): CarbonImmutable
    {
        return $date instanceof CarbonInterface
            ? CarbonImmutable::instance($date)->startOfDay()
            : CarbonImmutable::parse($date)->startOfDay();
    }
}
