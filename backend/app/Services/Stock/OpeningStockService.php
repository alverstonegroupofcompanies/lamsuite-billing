<?php

namespace App\Services\Stock;

use App\Models\ProductBatch;
use App\Models\StockLedgerEntry;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * An admin states what a batch really held when it was opened, and what it holds
 * now. The ledger is only ever added to: the difference in opening stock is
 * booked on the opening date, and whatever is then needed to reach the present
 * quantity is booked as an adjustment.
 */
class OpeningStockService
{
    public function __construct(private StockLedgerService $ledger)
    {
    }

    /** @return array{opening_qty:float, opening_date:?string, current_qty:float} */
    public function read(ProductBatch $batch): array
    {
        $openings = $this->entries($batch)->where('event_type', 'OPENING_STOCK');
        $first = (clone $openings)->min('created_at');

        return [
            'opening_qty' => round((float) $openings->sum('qty_delta'), 3),
            'opening_date' => $first ? substr((string) $first, 0, 10) : null,
            'current_qty' => round((float) $batch->stock_qty, 3),
        ];
    }

    /** @return array{opening_qty:float, opening_date:?string, current_qty:float} */
    public function correct(ProductBatch $batch, float $openingQty, string $date, float $currentQty, ?User $actor = null): array
    {
        return DB::transaction(function () use ($batch, $openingQty, $date, $currentQty, $actor) {
            $batch = ProductBatch::where('store_id', $batch->store_id)->whereKey($batch->id)->lockForUpdate()->firstOrFail();
            $openingDelta = round($openingQty - $this->read($batch)['opening_qty'], 3);
            $balancing = round($currentQty - (float) $batch->stock_qty - $openingDelta, 3);
            $openedAt = Carbon::parse($date)->startOfDay();

            $batch->update([
                'stock_qty' => round($currentQty, 3),
                'version' => (int) $batch->version + 1,
            ]);

            if (abs($openingDelta) >= 0.0005) {
                $this->post($batch, 'OPENING_STOCK', $openingDelta, $openingQty, $openedAt, $actor);
            }

            if (abs($balancing) >= 0.0005) {
                // Stock first entered as an adjustment was the opening stock all
                // along, so it is cancelled in the month that adjustment sits in.
                $cancels = $balancing < 0
                    ? $this->entries($batch)
                        ->whereIn('event_type', ['ADJUSTMENT_IN', 'RECONCILIATION_ADJUSTMENT'])
                        ->where('qty_delta', '>', 0)
                        ->where('created_at', '>=', $openedAt)
                        ->orderByDesc('created_at')
                        ->value('created_at')
                    : null;

                $this->post($batch, 'OPENING_CORRECTION', $balancing, $currentQty,
                    $cancels ? Carbon::parse($cancels) : now(), $actor);
            }

            $this->ledger->syncProductStock($batch->product);

            return $this->read($batch);
        });
    }

    private function entries(ProductBatch $batch)
    {
        return StockLedgerEntry::where('store_id', $batch->store_id)->where('batch_id', $batch->id);
    }

    private function post(ProductBatch $batch, string $event, float $delta, float $balance, Carbon $at, ?User $actor): void
    {
        $entry = new StockLedgerEntry([
            'store_id' => $batch->store_id,
            'product_id' => $batch->product_id,
            'batch_id' => $batch->id,
            'event_type' => $event,
            'qty_delta' => $delta,
            'reference_type' => 'opening_correction',
            'reference_id' => (string) $batch->id,
            'is_reconciled_negative' => $balance < 0,
            'balance_after' => $balance,
            'idempotency_key' => sprintf('%s_batch_%d_v%d', strtolower($event), $batch->id, (int) $batch->version),
            'staff_user_id' => $actor?->id,
        ]);
        $entry->created_at = $at;
        $entry->save();
    }
}
