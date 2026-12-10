<?php

namespace App\Services\DocumentNumbering;

use Carbon\CarbonInterface;
use Illuminate\Support\Facades\DB;

/**
 * DOC-001 / DOC-012: what the store's series look like right now, for display.
 *
 * One row per document type for the financial year that contains `$date`: the
 * rendered prefix, the next number the store will issue and whether the series
 * is locked by an issued number. It is a read — it never creates a sequence row,
 * so looking at the numbering cannot change it. The number a document gets is
 * decided only by NumberAllocator when the document commits.
 */
class SeriesView
{
    public function __construct(
        private readonly NumberingSettings $settings,
        private readonly NumberFormatter $formatter,
        private readonly FinancialYearResolver $years,
    ) {
    }

    /**
     * @return array{financial_year:string, items:list<array{doc_type:string,financial_year:string,prefix:string,padding:int,pad_zeros:bool,suffix:string,next_serial:int,next_number:string,locked:bool}>}
     */
    public function forStore(int $storeId, CarbonInterface|string|null $date = null): array
    {
        $financialYear = $this->years->resolve($storeId, $date ?? now());

        $rows = DB::table('document_sequences')
            ->where('store_id', $storeId)
            ->where('financial_year', $financialYear)
            ->get()
            ->keyBy('doc_type');

        $items = [];

        foreach (DocumentTypes::ALL as $type) {
            $row = $rows->get($type);

            if ($row) {
                $prefix = (string) $row->prefix;
                $padding = (int) $row->padding;
                $padZeros = (bool) $row->pad_zeros;
                $suffix = (string) ($row->suffix ?? '');
                $next = (int) $row->next_number;
                $locked = $row->locked_at !== null;
            } else {
                $series = $this->settings->series($storeId, $type);
                $prefix = $this->settings->renderedPrefix($storeId, $type, $financialYear);
                $padding = (int) $series['padding'];
                $padZeros = (bool) $series['pad_zeros'];
                $suffix = (string) $series['suffix'];
                $next = (int) $series['start'];
                $locked = false;
            }

            $items[] = [
                'doc_type' => $type,
                'financial_year' => $financialYear,
                'prefix' => $prefix,
                'padding' => $padding,
                'pad_zeros' => $padZeros,
                'suffix' => $suffix,
                'next_serial' => $next,
                'next_number' => $this->formatter->render($prefix, $next, $padding, $padZeros, $suffix),
                'locked' => $locked,
            ];
        }

        return ['financial_year' => $financialYear, 'items' => $items];
    }
}
