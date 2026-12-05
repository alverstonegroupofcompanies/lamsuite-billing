<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/**
 * Batches in stock that expire within the threshold of the window's end date
 * (till row: NearExpiryRow). Threshold 0 lists expired batches only.
 */
class NearExpiryReport extends SqlTillReport
{
    public function key(): string { return 'near-expiry'; }

    public function rules(): array { return ['threshold_days' => 'nullable|integer|min:0|max:730']; }

    public function defaultSort(): array { return ['days_remaining', 'asc']; }

    protected function columns(): array
    {
        return [
            'product_name' => 'string', 'generic_name' => 'string', 'batch_no' => 'string', 'expiry_date' => 'date',
            'days_remaining' => 'int', 'stock_qty' => 'float', 'mrp' => 'float', 'loss_risk_value' => 'float',
            'urgency' => 'string',
        ];
    }

    protected function searchColumns(): array { return ['product_name', 'generic_name', 'batch_no']; }

    protected function sums(): array { return ['stock_qty', 'loss_risk_value']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $threshold = (int) ($filters['threshold_days'] ?? 60);
        $days = '(-' . ReportSql::daysUntil('b.expiry_date') . ')';
        $asOf = $window['to'];

        return DB::table('product_batches as b')
            ->join('products as p', 'p.id', '=', 'b.product_id')
            ->where('b.store_id', $storeId)
            ->where('b.stock_qty', '>', 0)
            ->whereNotNull('b.expiry_date')
            ->whereRaw($threshold === 0 ? "{$days} <= 0" : "{$days} <= ?", $threshold === 0 ? [$asOf] : [$asOf, $threshold])
            ->selectRaw("p.name as product_name, p.generic_name, b.batch_no, b.expiry_date, {$days} as days_remaining,
                b.stock_qty, COALESCE(b.mrp, p.mrp, 0) as mrp, b.stock_qty * COALESCE(b.mrp, p.mrp, 0) as loss_risk_value,
                CASE WHEN {$days} <= 0 THEN 'expired' WHEN {$days} <= 30 THEN 'critical'
                     WHEN {$days} <= 60 THEN 'warning' ELSE 'notice' END as urgency",
                [$asOf, $asOf, $asOf, $asOf]);
    }
}
