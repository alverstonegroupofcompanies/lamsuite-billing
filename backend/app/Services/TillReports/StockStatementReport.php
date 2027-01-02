<?php

namespace App\Services\TillReports;

use Illuminate\Support\Facades\DB;

/**
 * Opening and closing quantity of every batch for a period, from the stock
 * ledger. Opening stock entered inside the period counts as opening, not as
 * stock that came in.
 */
class StockStatementReport extends ArrayTillReport
{
    private const COLUMNS = [
        'PURCHASE' => 'purchased_qty',
        'SALES RETURN' => 'sales_return_qty',
        'SALE' => 'sold_qty',
        'PURCHASE RETURN' => 'purchase_return_qty',
        'TRANSFER' => 'transfer_qty',
        'ADJUSTMENT' => 'adjustment_qty',
    ];

    public function key(): string { return 'stock-statement'; }

    public function defaultSort(): array { return ['product_name', 'asc']; }

    protected function sortKeys(): array
    {
        return ['product_name', 'batch_no', 'opening_qty', 'closing_qty', ...array_values(self::COLUMNS)];
    }

    protected function searchColumns(): array { return ['product_name', 'batch_no']; }

    protected function sums(): array { return ['opening_qty', 'closing_qty', ...array_values(self::COLUMNS)]; }

    protected function rows(int $storeId, array $window, array $filters): array
    {
        $groups = DB::table('stock_ledger_entries as e')
            ->leftJoin('products as p', 'p.id', '=', 'e.product_id')
            ->leftJoin('product_batches as b', 'b.id', '=', 'e.batch_id')
            ->where('e.store_id', $storeId)
            ->whereDate('e.created_at', '<=', $window['to'])
            ->selectRaw('e.product_id, e.batch_id, p.name as product_name, b.batch_no, e.event_type,
                CASE WHEN DATE(e.created_at) < ? THEN 1 ELSE 0 END as is_before,
                CASE WHEN e.qty_delta < 0 THEN 1 ELSE 0 END as is_out,
                SUM(e.qty_delta) as qty', [$window['from']])
            ->groupByRaw('1, 2, 3, 4, 5, 6, 7')
            ->get();

        $rows = [];
        foreach ($groups as $g) {
            $key = $g->product_id . ':' . $g->batch_id;
            $rows[$key] ??= [
                'product_id' => (string) $g->product_id,
                'product_name' => (string) ($g->product_name ?? ''),
                'batch_no' => (string) ($g->batch_no ?? ''),
                'opening_qty' => 0.0,
                ...array_fill_keys(array_values(self::COLUMNS), 0.0),
                'closing_qty' => 0.0,
            ];

            $qty = (float) $g->qty;
            $event = (string) $g->event_type;
            $rows[$key]['closing_qty'] += $qty;

            if ($g->is_before || $event === 'OPENING_STOCK') {
                $rows[$key]['opening_qty'] += $qty;
                continue;
            }

            $type = StockMovementLedgerReport::voucherType($event, (float) $g->qty);
            // Sold and returned-to-supplier read as positive quantities going out.
            $sign = in_array($type, ['SALE', 'PURCHASE RETURN'], true) ? -1 : 1;
            $rows[$key][self::COLUMNS[$type]] += $sign * $qty;
        }

        return array_values(array_map(
            fn (array $row) => array_map(fn ($v) => is_float($v) ? round($v, 3) : $v, $row),
            $rows
        ));
    }
}
