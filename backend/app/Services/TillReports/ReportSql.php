<?php

namespace App\Services\TillReports;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/** T1.8: SQL fragments several counter reports share. */
final class ReportSql
{
    /** Sales returns are stored as invoices with one of these module keys. */
    public const RETURN_KEYS = ['credit_note', 'sales_return'];

    /** Per-invoice item tax, with taxable worked back from the total when a line lacks it. */
    public static function itemTaxByInvoice(): Builder
    {
        return DB::table('invoice_items')
            ->selectRaw('invoice_id, COUNT(*) as n,'
                . ' SUM(' . self::lineTaxable('') . ') as taxable,'
                . ' SUM(COALESCE(cgst_amount,0)) as cgst, SUM(COALESCE(sgst_amount,0)) as sgst,'
                . ' SUM(COALESCE(igst_amount,0)) as igst')
            ->groupBy('invoice_id');
    }

    /** A line's taxable value; `$a` is the table alias with its dot, or ''. */
    public static function lineTaxable(string $a): string
    {
        return "COALESCE({$a}taxable_amount, {$a}total_amount - COALESCE({$a}cgst_amount,0)"
            . " - COALESCE({$a}sgst_amount,0) - COALESCE({$a}igst_amount,0))";
    }

    /** @return array{0:string,1:string,2:string,3:string} taxable, cgst, sgst, igst expressions */
    public static function taxWithHeaderFallback(string $items, string $invoice): array
    {
        return [
            "CASE WHEN {$items}.n > 0 THEN {$items}.taxable ELSE COALESCE({$invoice}.taxable_subtotal, {$invoice}.subtotal, 0) END",
            "CASE WHEN {$items}.n > 0 THEN {$items}.cgst ELSE COALESCE({$invoice}.cgst_total, 0) END",
            "CASE WHEN {$items}.n > 0 THEN {$items}.sgst ELSE COALESCE({$invoice}.sgst_total, 0) END",
            "CASE WHEN {$items}.n > 0 THEN {$items}.igst ELSE COALESCE({$invoice}.igst_total, 0) END",
        ];
    }

    /** String concatenation that works on SQLite and MySQL. */
    public static function concat(string ...$parts): string
    {
        return DB::getDriverName() === 'sqlite'
            ? '(' . implode(' || ', $parts) . ')'
            : 'CONCAT(' . implode(', ', $parts) . ')';
    }

    /** Whole days from `$column` to the date bound as `?`. */
    public static function daysUntil(string $column): string
    {
        return DB::getDriverName() === 'sqlite'
            ? "CAST(julianday(?) - julianday(DATE({$column})) AS INTEGER)"
            : "DATEDIFF(?, DATE({$column}))";
    }

    /** Purchase documents that are supplier bills (not orders, requisitions or returns). */
    public const PURCHASE_RETURN_KEYS = ['purchase_return', 'debit_note'];

    public const PURCHASE_ORDER_KEYS = ['purchase_order', 'order', 'po'];

    /** Live purchase documents of the store (cancelled and orders excluded). */
    public static function livePurchases(string $alias, int $storeId): Builder
    {
        return DB::table("purchases as {$alias}")
            ->where("{$alias}.store_id", $storeId)
            ->where(fn ($q) => $q->where("{$alias}.status", '!=', 'cancelled')->orWhereNull("{$alias}.status"))
            ->where(fn ($q) => $q->whereNotIn("{$alias}.module_key", self::PURCHASE_ORDER_KEYS)->orWhereNull("{$alias}.module_key"));
    }

    /** -1 for a purchase return, +1 for a bill. */
    public static function purchaseSign(string $purchase): string
    {
        return "CASE WHEN {$purchase}.module_key IN ('purchase_return','debit_note') THEN -1 ELSE 1 END";
    }

    /**
     * Cost of one sold line: the batch's landed rate when a charge moved it,
     * else its purchase rate, else 70% of the product's selling rate. The batch
     * is matched on product and batch number together (the till looked a line up
     * by batch id or bare batch number, so a line without a batch id never
     * matched and was costed at the 70% estimate).
     * Expects aliases ii (invoice_items), b (product_batches), pr (products).
     */
    public static function lineCost(): string
    {
        $unit = 'COALESCE(NULLIF(b.landed_cost_rate, 0), NULLIF(b.purchase_rate, 0), COALESCE(pr.sel_rate, pr.mrp, 0) * 0.7)';

        return "(COALESCE(ii.qty,0) + COALESCE(ii.loose_qty,0) / COALESCE(NULLIF(ii.units_per_pack,0),1)) * {$unit}";
    }

    /** +1 for a sale, -1 for a return. */
    public static function sign(string $invoice): string
    {
        return "CASE WHEN {$invoice}.module_key IN ('credit_note','sales_return') THEN -1 ELSE 1 END";
    }

    /** Invoices of the store in the window, cancelled ones excluded. */
    public static function liveInvoices(string $alias, int $storeId, array $window): Builder
    {
        return DB::table("invoices as {$alias}")
            ->where("{$alias}.store_id", $storeId)
            ->whereDate("{$alias}.invoice_date", '>=', $window['from'])
            ->whereDate("{$alias}.invoice_date", '<=', $window['to'])
            ->where(fn ($q) => $q->where("{$alias}.status", '!=', 'cancelled')->orWhereNull("{$alias}.status"));
    }
}
