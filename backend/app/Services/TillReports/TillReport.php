<?php

namespace App\Services\TillReports;

/**
 * T1.8 (CR 2026-12-05): one report the counter reads from the server.
 *
 * A report states its own filters and sortable columns; the controller handles
 * the window, search, sort and paging the same way for every report.
 */
interface TillReport
{
    /** The id the till and the permission profile use, e.g. "sales-register". */
    public function key(): string;

    /** Extra validation rules for this report's own filters. */
    public function rules(): array;

    /** Columns a client may sort by, mapped to SQL expressions. */
    public function sortable(): array;

    public function defaultSort(): array;

    /**
     * @param array{from:string,to:string,q:?string,sort:string,dir:string,page:int,page_size:int} $window
     * @return array{rows:list<array<string,mixed>>, total_count:int, summary:array<string,float|int>}
     */
    public function run(int $storeId, array $window, array $filters): array;
}
