<?php

namespace App\Services\Purchase;

use App\Models\Purchase;

/**
 * How much of an order has arrived is read off the live bills raised against it, so a
 * cancelled or revised bill gives its quantities back without any running tally.
 */
class PurchaseOrderReceipt
{
    /** This store's order, named by the server's row id or the till's own id. */
    public function find(int $storeId, $key): ?Purchase
    {
        $key = trim((string) $key);
        if ($key === '') {
            return null;
        }

        return Purchase::where('store_id', $storeId)
            ->whereIn('module_key', PurchasePostingService::ORDER_MODULES)
            ->where(function ($q) use ($key) {
                $q->where('external_id', $key);
                if (ctype_digit($key)) {
                    $q->orWhere('id', (int) $key);
                }
            })
            ->first();
    }

    public function refresh(?int $orderId): void
    {
        $order = $orderId ? Purchase::with('items')->find($orderId) : null;
        if (!$order || strtolower((string) $order->status) === 'cancelled') {
            return;
        }

        $key = fn ($item) => (string) ($item->product_id ?: mb_strtolower(trim((string) $item->product_name)));

        $arrived = [];
        $bills = Purchase::with('items')
            ->where('store_id', $order->store_id)
            ->where('source_order_id', $order->id)
            ->where('status', '!=', 'cancelled')
            ->get();
        foreach ($bills as $bill) {
            foreach ($bill->items as $item) {
                $arrived[$key($item)] = ($arrived[$key($item)] ?? 0.0) + (float) ($item->pack_qty ?: $item->qty);
            }
        }

        $complete = true;
        $started = false;
        foreach ($order->items as $item) {
            // What arrived before bills named their order stays; the bills fill the rest.
            $before = min((float) $item->qty, (float) $item->received_before);
            $fromBills = min((float) $item->qty - $before, $arrived[$key($item)] ?? 0.0);
            $arrived[$key($item)] = ($arrived[$key($item)] ?? 0.0) - $fromBills;
            $received = $before + $fromBills;
            $item->update(['received_qty' => $received]);

            $started = $started || $received > 0;
            $complete = $complete && $received >= (float) $item->qty - 0.0001;
        }

        $open = $order->module_key === 'order' ? 'draft' : 'pending';
        $order->update([
            'status' => $complete && $started ? 'completed' : ($started ? 'partially_received' : $open),
            'version' => (int) $order->version + 1,
        ]);
    }
}
