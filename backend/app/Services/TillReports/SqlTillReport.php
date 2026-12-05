<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/**
 * T1.8: a report that is one SQL query whose columns are already named like the
 * till's row type. The base does the parts every report shares, in SQL: search
 * over named columns, totals across every matching row (not just the page),
 * whitelisted sorting, paging, and casting each value to the type the till's
 * grid expects.
 */
abstract class SqlTillReport implements TillReport
{
    /** The rows, one per output row, columns aliased to the row keys. */
    abstract protected function query(int $storeId, array $window, array $filters): Builder;

    /** @return array<string, 'float'|'int'|'string'|'date'|'ms'> row key => type, in output order */
    abstract protected function columns(): array;

    /**
     * A last pass over the page's rows, for values one SQL row cannot carry
     * (a nested charge summary, a joined list). Runs on the page only.
     *
     * @param list<array<string,mixed>> $rows
     * @return list<array<string,mixed>>
     */
    protected function decorate(array $rows): array
    {
        return $rows;
    }

    /** Row keys the free-text search looks in. */
    protected function searchColumns(): array
    {
        return [];
    }

    /** Row keys totalled into the summary. */
    protected function sums(): array
    {
        return [];
    }

    /** row key => value shown when the stored value is empty */
    protected function defaults(): array
    {
        return [];
    }

    public function rules(): array
    {
        return [];
    }

    public function sortable(): array
    {
        $keys = array_keys($this->columns());

        return array_combine($keys, array_map(fn ($k) => 'r.' . $k, $keys));
    }

    public function run(int $storeId, array $window, array $filters): array
    {
        $rows = DB::query()->fromSub($this->query($storeId, $window, $filters), 'r');

        if (!empty($window['q']) && $this->searchColumns() !== []) {
            $like = '%' . mb_strtolower($window['q']) . '%';
            $rows->where(function ($q) use ($like) {
                foreach ($this->searchColumns() as $column) {
                    $q->orWhereRaw('LOWER(r.' . $column . ') LIKE ?', [$like]);
                }
            });
        }

        $aggregates = ['COUNT(*) as __n'];
        foreach ($this->sums() as $key) {
            $aggregates[] = "SUM(r.{$key}) as {$key}";
        }
        $totals = (clone $rows)->selectRaw(implode(', ', $aggregates))->first();

        $sortColumn = $this->sortable()[$window['sort']] ?? null;
        $page = $rows->select('r.*');
        if ($sortColumn !== null) {
            $page->orderBy(DB::raw($sortColumn), $window['dir']);
        }
        $first = array_key_first($this->columns());
        $page->orderBy('r.' . $first, $window['dir']);

        $results = $page
            ->offset(($window['page'] - 1) * $window['page_size'])
            ->limit($window['page_size'])
            ->get();

        $summary = [];
        foreach ($this->sums() as $key) {
            $summary[$key] = round((float) ($totals->{$key} ?? 0), 2);
        }

        return [
            'rows' => $this->decorate($results->map(fn ($row) => $this->shape((array) $row))->all()),
            'total_count' => (int) ($totals->__n ?? 0),
            'summary' => $summary,
        ];
    }

    /** @return array<string, mixed> */
    private function shape(array $row): array
    {
        $defaults = $this->defaults();
        $out = [];

        foreach ($this->columns() as $key => $type) {
            $value = $row[$key] ?? null;

            if (($value === null || $value === '') && array_key_exists($key, $defaults)) {
                $value = $defaults[$key];
            }

            $out[$key] = match ($type) {
                'float' => round((float) $value, 2),
                'int' => (int) $value,
                'date' => $value === null ? '' : substr((string) $value, 0, 10),
                'ms' => $value ? (int) (strtotime((string) $value) * 1000) : 0,
                default => $value === null ? '' : (string) $value,
            };
        }

        return $out;
    }
}
