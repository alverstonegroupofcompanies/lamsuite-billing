<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/** Stock on hand per batch with cost and MRP valuation (till row: StockSummaryRow). Not dated: it is now. */
class StockSummaryReport extends SqlTillReport
{
    public function key(): string { return 'stock-summary'; }

    public function rules(): array { return ['stock_filter' => 'nullable|in:all,positive,zero']; }

    public function defaultSort(): array { return ['purchase_valuation', 'desc']; }

    protected function columns(): array
    {
        return [
            'product_id' => 'string', 'product_name' => 'string', 'generic_name' => 'string', 'barcode' => 'string',
            'batch_no' => 'string', 'expiry_date' => 'date', 'qty' => 'float', 'loose_qty' => 'float',
            'purchase_rate' => 'float', 'sale_rate' => 'float', 'mrp' => 'float', 'purchase_valuation' => 'float',
            'mrp_valuation' => 'float',
        ];
    }

    protected function searchColumns(): array { return ['product_name', 'generic_name', 'barcode', 'batch_no']; }

    protected function sums(): array { return ['qty', 'purchase_valuation', 'mrp_valuation']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $query = DB::table('product_batches as b')
            ->join('products as p', 'p.id', '=', 'b.product_id')
            ->where('b.store_id', $storeId)
            ->where('p.is_active', true)
            ->selectRaw('p.id as product_id, p.name as product_name, p.generic_name, p.barcode, b.batch_no, b.expiry_date,
                COALESCE(b.stock_qty,0) as qty, 0 as loose_qty, COALESCE(b.purchase_rate,0) as purchase_rate,
                COALESCE(b.selling_rate, p.sel_rate, 0) as sale_rate, COALESCE(b.mrp, p.mrp, 0) as mrp,
                COALESCE(b.stock_qty,0) * COALESCE(b.purchase_rate,0) as purchase_valuation,
                COALESCE(b.stock_qty,0) * COALESCE(b.mrp, p.mrp, 0) as mrp_valuation');

        match ($filters['stock_filter'] ?? 'all') {
            'positive' => $query->where('b.stock_qty', '>', 0),
            'zero' => $query->where(fn ($q) => $q->where('b.stock_qty', '<=', 0)->orWhereNull('b.stock_qty')),
            default => null,
        };

        return $query;
    }
}
