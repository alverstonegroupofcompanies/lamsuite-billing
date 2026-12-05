<?php

namespace App\Services\TillReports;

/**
 * T1.8: a report whose rows come from an existing server service (or need a
 * running balance) rather than one SQL query. Search, totals, sort and paging
 * are applied to the full row set in PHP, the same way for every such report.
 */
abstract class ArrayTillReport implements TillReport
{
    /** @return list<array<string,mixed>> every matching row, already in the till's row shape */
    abstract protected function rows(int $storeId, array $window, array $filters): array;

    /** @return list<string> sortable row keys */
    abstract protected function sortKeys(): array;

    protected function searchColumns(): array
    {
        return [];
    }

    protected function sums(): array
    {
        return [];
    }

    public function rules(): array
    {
        return [];
    }

    /** Ledgers keep their own order (running balance); others sort by the request. */
    protected function keepsOwnOrder(): bool
    {
        return false;
    }

    public function sortable(): array
    {
        return array_combine($this->sortKeys(), $this->sortKeys());
    }

    public function run(int $storeId, array $window, array $filters): array
    {
        $rows = $this->rows($storeId, $window, $filters);

        if (!empty($window['q']) && $this->searchColumns() !== []) {
            $needle = mb_strtolower($window['q']);
            $rows = array_values(array_filter($rows, function (array $row) use ($needle) {
                foreach ($this->searchColumns() as $key) {
                    if (str_contains(mb_strtolower((string) ($row[$key] ?? '')), $needle)) {
                        return true;
                    }
                }

                return false;
            }));
        }

        $summary = [];
        foreach ($this->sums() as $key) {
            $summary[$key] = round(array_sum(array_map(fn ($r) => (float) ($r[$key] ?? 0), $rows)), 2);
        }

        if (!$this->keepsOwnOrder()) {
            $key = $window['sort'];
            $sign = $window['dir'] === 'asc' ? 1 : -1;
            usort($rows, function ($a, $b) use ($key, $sign) {
                $x = $a[$key] ?? null;
                $y = $b[$key] ?? null;

                return $sign * (is_numeric($x) && is_numeric($y) ? ($x <=> $y) : strcmp((string) $x, (string) $y));
            });
        }

        return [
            'rows' => array_slice($rows, ($window['page'] - 1) * $window['page_size'], $window['page_size']),
            'total_count' => count($rows),
            'summary' => $summary,
        ];
    }
}
