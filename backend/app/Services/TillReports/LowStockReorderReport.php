<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/**
 * Products at or below their reorder level, with a suggested order (till row:
 * LowStockReorderRow). Reorder level 10 when none is set; the order value uses
 * the latest batch cost, or 70% of the selling rate when no cost is known.
 */
class LowStockReorderReport extends SqlTillReport
{
    public function key(): string { return 'low-stock-reorder'; }

    public function rules(): array { return ['urgency' => 'nullable|in:all,critical,low']; }

    public function defaultSort(): array { return ['deficit_qty', 'desc']; }

    protected function columns(): array
    {
        return [
            'product_id' => 'string', 'product_name' => 'string', 'generic_name' => 'string', 'rack_location' => 'string',
            'current_stock' => 'float', 'reorder_level' => 'float', 'deficit_qty' => 'float',
            'suggested_order_qty' => 'int', 'purchase_rate' => 'float', 'estimated_order_value' => 'float',
            'stock_status' => 'string',
        ];
    }

    protected function searchColumns(): array { return ['product_name', 'generic_name', 'rack_location']; }

    protected function sums(): array { return ['estimated_order_value']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $stock = DB::table('product_batches')->selectRaw('product_id, SUM(COALESCE(stock_qty,0)) as qty')
            ->where('store_id', $storeId)->groupBy('product_id');
        $lastCost = '(SELECT b2.purchase_rate FROM product_batches b2 WHERE b2.product_id = p.id AND b2.purchase_rate > 0 ORDER BY b2.id DESC LIMIT 1)';
        $level = 'COALESCE(NULLIF(p.reorder_level, 0), 10)';
        $qty = 'COALESCE(s.qty, 0)';
        $positive = "CASE WHEN {$qty} > 0 THEN {$qty} ELSE 0 END";
        $suggested = "CASE WHEN {$level} * 2 - {$positive} > 10 THEN {$level} * 2 - {$positive} ELSE 10 END";
        $rate = "COALESCE({$lastCost}, COALESCE(p.sel_rate, p.mrp, 0) * 0.7)";

        $query = DB::table('products as p')
            ->leftJoinSub($stock, 's', 's.product_id', '=', 'p.id')
            ->where('p.store_id', $storeId)
            ->where('p.is_active', true)
            ->whereRaw("{$qty} <= {$level}")
            ->selectRaw("p.id as product_id, p.name as product_name, p.generic_name, p.rack_location,
                {$qty} as current_stock, {$level} as reorder_level,
                CASE WHEN {$level} - {$qty} > 0 THEN {$level} - {$qty} ELSE 0 END as deficit_qty,
                {$suggested} as suggested_order_qty, {$rate} as purchase_rate,
                ({$suggested}) * ({$rate}) as estimated_order_value,
                CASE WHEN {$qty} <= 0 THEN 'CRITICAL OUT OF STOCK' ELSE 'LOW STOCK REORDER' END as stock_status");

        match ($filters['urgency'] ?? 'all') {
            'critical' => $query->whereRaw("{$qty} <= 0"),
            'low' => $query->whereRaw("{$qty} > 0"),
            default => null,
        };

        return $query;
    }
}
