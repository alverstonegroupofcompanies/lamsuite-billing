<?php

namespace App\Services\TillReports;

use Illuminate\Support\Facades\DB;

/**
 * Every stock movement in the window, from the server's stock ledger — the
 * record stock is the sum of — so adjustments, transfers and opening stock
 * appear beside sales and purchases (till row: StockMovementLedgerRow).
 */
class StockMovementLedgerReport extends ArrayTillReport
{
    public function key(): string { return 'stock-movement-ledger'; }

    public function rules(): array
    {
        return ['movement_type' => 'nullable|in:all,SALE,PURCHASE,SALES RETURN,PURCHASE RETURN,ADJUSTMENT,TRANSFER'];
    }

    public function defaultSort(): array { return ['date', 'desc']; }

    protected function sortKeys(): array { return ['date', 'product_name', 'voucher_type', 'inward_qty', 'outward_qty', 'total_value']; }

    protected function searchColumns(): array { return ['product_name', 'batch_no', 'voucher_no', 'party_name']; }

    protected function sums(): array { return ['inward_qty', 'outward_qty', 'total_value']; }

    protected function rows(int $storeId, array $window, array $filters): array
    {
        $entries = DB::table('stock_ledger_entries as e')
            ->leftJoin('products as p', 'p.id', '=', 'e.product_id')
            ->leftJoin('product_batches as b', 'b.id', '=', 'e.batch_id')
            ->where('e.store_id', $storeId)
            ->whereDate('e.created_at', '>=', $window['from'])
            ->whereDate('e.created_at', '<=', $window['to'])
            ->orderBy('e.id')
            ->get(['e.id', 'e.created_at', 'e.product_id', 'p.name as product_name', 'b.batch_no', 'e.event_type',
                'e.qty_delta', 'e.reference_type', 'e.reference_id', 'b.purchase_rate', 'b.selling_rate']);

        $numbers = self::documentNumbers($entries);
        $wanted = $filters['movement_type'] ?? 'all';
        $rows = [];

        foreach ($entries as $e) {
            $qty = (float) $e->qty_delta;
            $type = self::voucherType((string) $e->event_type, $qty);
            if ($wanted !== 'all' && $type !== $wanted) {
                continue;
            }

            [$number, $party] = $numbers[strtolower((string) $e->reference_type) . ':' . $e->reference_id] ?? [null, null];
            $rate = round((float) ($type === 'SALE' ? ($e->selling_rate ?? $e->purchase_rate) : $e->purchase_rate), 2);

            $rows[] = [
                'date' => substr((string) $e->created_at, 0, 10),
                'product_id' => (string) $e->product_id,
                'product_name' => (string) ($e->product_name ?? ''),
                'batch_no' => (string) ($e->batch_no ?? ''),
                'voucher_type' => $type,
                'voucher_no' => (string) ($number ?? strtoupper((string) $e->reference_type) . '-' . $e->reference_id),
                'party_name' => $party,
                'inward_qty' => $qty > 0 ? round($qty, 2) : 0.0,
                'outward_qty' => $qty < 0 ? round(-$qty, 2) : 0.0,
                'unit_rate' => $rate,
                'total_value' => round(abs($qty) * $rate, 2),
            ];
        }

        return $rows;
    }

    public static function voucherType(string $event, float $qty): string
    {
        $event = strtolower($event);

        return match (true) {
            str_contains($event, 'transfer') => 'TRANSFER',
            str_contains($event, 'purchase_return') || str_contains($event, 'debit') => 'PURCHASE RETURN',
            str_contains($event, 'credit_note') || str_contains($event, 'sales_return') || ($event === 'return' && $qty > 0) => 'SALES RETURN',
            str_contains($event, 'purchase') || str_contains($event, 'grn') || str_contains($event, 'receipt') => 'PURCHASE',
            str_contains($event, 'sale') => 'SALE',
            default => 'ADJUSTMENT',
        };
    }

    /** @return array<string, array{0:?string,1:?string}> "type:id" => [number, party] */
    public static function documentNumbers($entries): array
    {
        $ids = fn (array $types) => $entries
            ->filter(fn ($e) => in_array(strtolower((string) $e->reference_type), $types, true))
            ->pluck('reference_id')->filter(fn ($id) => is_numeric($id))->map(fn ($id) => (int) $id)->unique()->values()->all();

        $out = [];
        $add = function (array $types, $rows) use (&$out) {
            foreach ($rows as $r) {
                foreach ($types as $t) {
                    $out[$t . ':' . $r->id] = [$r->number, $r->party];
                }
            }
        };

        $invoiceTypes = ['invoice', 'invoice_cancel', 'credit_note', 'sales_return'];
        $add($invoiceTypes, DB::table('invoices')->whereIn('id', $ids($invoiceTypes))
            ->get(['id', 'invoice_number as number', 'customer_name as party']));

        $purchaseTypes = ['purchase', 'purchase_return', 'debit_note'];
        $add($purchaseTypes, DB::table('purchases')->whereIn('id', $ids($purchaseTypes))
            ->get(['id', DB::raw('COALESCE(document_number, invoice_number) as number'), 'supplier_name as party']));

        $transferTypes = ['stock_transfer'];
        $add($transferTypes, DB::table('stock_transfers')->whereIn('id', $ids($transferTypes))
            ->get(['id', 'transfer_number as number', DB::raw('NULL as party')]));

        $adjustTypes = ['adjustment', 'stock_adjustment'];
        $add($adjustTypes, DB::table('stock_adjustment_documents')->whereIn('id', $ids($adjustTypes))
            ->get(['id', 'document_number as number', DB::raw('NULL as party')]));

        // An adjustment posted from a till is referred to by the document's own id.
        $keyed = $entries
            ->filter(fn ($e) => in_array(strtolower((string) $e->reference_type), $adjustTypes, true))
            ->pluck('reference_id')->filter(fn ($id) => $id !== null && ! is_numeric($id))->unique()->values()->all();
        foreach (DB::table('stock_adjustment_documents')->whereIn('document_id', $keyed)->get(['document_id', 'document_number']) as $doc) {
            foreach ($adjustTypes as $t) {
                $out[$t . ':' . $doc->document_id] = [$doc->document_number, null];
            }
        }

        return $out;
    }
}
