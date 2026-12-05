<?php

namespace App\Services\TillReports;

use App\Models\Purchase;
use App\Services\Reports\PurchaseRegisterService;
use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/**
 * Supplier bills in the window with their charge breakdown (till row:
 * PurchaseDocumentRecord + items_summary + charge_summary). The charge summary
 * is the server's own PurchaseRegisterService, the one the admin panel and the
 * purchases export use, so the counter and the panel cannot disagree.
 * Purchase orders and returns are not bills: they have their own registers.
 */
class PurchaseRegisterReport extends SqlTillReport
{
    public function key(): string { return 'purchase-register'; }

    public function rules(): array
    {
        return [
            'payment_status' => 'nullable|in:all,paid,partial,unpaid',
            'has_charges' => 'nullable|in:all,with,without',
        ];
    }

    public function defaultSort(): array { return ['purchase_date', 'desc']; }

    protected function columns(): array
    {
        return [
            'id' => 'string', 'purchase_number' => 'string', 'purchase_date' => 'date', 'supplier_id' => 'string',
            'supplier_name' => 'string', 'supplier_invoice_no' => 'string', 'supplier_gstin' => 'string',
            'subtotal' => 'float', 'cgst_total' => 'float', 'sgst_total' => 'float', 'igst_total' => 'float',
            'tax_total' => 'float', 'round_off' => 'float', 'grand_total' => 'float', 'paid_amount' => 'float',
            'payment_status' => 'string', 'is_interstate' => 'int', 'module_key' => 'string', 'status' => 'string',
        ];
    }

    protected function searchColumns(): array { return ['purchase_number', 'supplier_name', 'supplier_invoice_no']; }

    protected function sums(): array { return ['subtotal', 'cgst_total', 'sgst_total', 'igst_total', 'tax_total', 'grand_total']; }

    protected function query(int $storeId, array $window, array $filters): Builder
    {
        $status = "CASE WHEN COALESCE(p.paid_amount,0) >= COALESCE(p.grand_total,0) - 0.005 THEN 'paid'"
            . " WHEN COALESCE(p.paid_amount,0) > 0 THEN 'partial' ELSE 'unpaid' END";

        $query = ReportSql::livePurchases('p', $storeId)
            ->where(fn ($q) => $q->whereNotIn('p.module_key', ReportSql::PURCHASE_RETURN_KEYS)->orWhereNull('p.module_key'))
            ->whereDate('p.invoice_date', '>=', $window['from'])
            ->whereDate('p.invoice_date', '<=', $window['to'])
            ->selectRaw("p.id, COALESCE(p.document_number, p.invoice_number) as purchase_number, p.invoice_date as purchase_date,
                p.supplier_id, p.supplier_name, COALESCE(p.supplier_invoice_no, p.invoice_number) as supplier_invoice_no,
                p.supplier_gstin, p.subtotal, p.cgst_total, p.sgst_total, p.igst_total, p.tax_total, p.round_off,
                p.grand_total, p.paid_amount, {$status} as payment_status, p.is_interstate, p.module_key, p.status");

        if (!empty($filters['payment_status']) && $filters['payment_status'] !== 'all') {
            $query->whereRaw("{$status} = ?", [$filters['payment_status']]);
        }

        $hasCharges = $filters['has_charges'] ?? 'all';
        if ($hasCharges !== 'all') {
            $exists = DB::table('purchase_charges as pc')->whereColumn('pc.purchase_id', 'p.id');
            $hasCharges === 'with'
                ? $query->where(fn ($q) => $q->whereExists($exists)->orWhere('p.freight_charges', '>', 0))
                : $query->whereNotExists($exists)->where(fn ($q) => $q->whereNull('p.freight_charges')->orWhere('p.freight_charges', '<=', 0));
        }

        return $query;
    }

    protected function decorate(array $rows): array
    {
        $ids = array_map(fn ($r) => (int) $r['id'], $rows);
        $purchases = Purchase::with(['items', 'charges'])->whereIn('id', $ids)->get()->keyBy('id');
        $register = app(PurchaseRegisterService::class);

        return array_map(function (array $row) use ($purchases, $register) {
            $purchase = $purchases->get((int) $row['id']);
            $row['items_summary'] = $purchase
                ? $purchase->items->map(fn ($i) => $i->product_name . ($i->pack_qty ? ' (' . (float) $i->pack_qty . ')' : ''))->implode(', ')
                : '';
            $row['charge_summary'] = $purchase ? $register->summary($purchase) : null;

            return $row;
        }, $rows);
    }
}
