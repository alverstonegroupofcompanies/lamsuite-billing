<?php

namespace App\Services\TillReports;

/** T1.8: every report a counter can read from the server, by its id. */
final class TillReportRegistry
{
    /** @var array<string, class-string<TillReport>> */
    private const REPORTS = [
        'sales-register' => SalesRegisterReport::class,
    ];

    /** @return list<string> */
    public static function keys(): array
    {
        return array_keys(self::REPORTS);
    }

    public static function find(string $key): ?TillReport
    {
        $class = self::REPORTS[$key] ?? null;

        return $class ? app($class) : null;
    }
}
