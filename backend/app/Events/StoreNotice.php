<?php

namespace App\Events;

use Illuminate\Broadcasting\InteractsWithSockets;
use Illuminate\Broadcasting\PrivateChannel;
use Illuminate\Contracts\Broadcasting\ShouldBroadcast;
use Illuminate\Contracts\Events\ShouldDispatchAfterCommit;
use Illuminate\Foundation\Events\Dispatchable;

/**
 * ONL-012 (CR 2026-12-05): "something of this kind changed in your store".
 *
 * Sent on the store's private channel after the transaction that made the
 * change commits, so a rolled-back write is never announced. It names what
 * changed (kind, entity, id and a document number) and carries no business
 * fields: a client that cares reloads the record from the server.
 */
class StoreNotice implements ShouldBroadcast, ShouldDispatchAfterCommit
{
    use Dispatchable, InteractsWithSockets;

    public const KINDS = [
        'document.committed',
        'master.changed',
        'stock.changed',
        'held_bill.changed',
        'settings.changed',
        'counter.status',
    ];

    /** model => [kind, entity] — every model that announces its changes. */
    public const KINDS_BY_MODEL = [
        \App\Models\Invoice::class => ['document.committed', 'invoice'],
        \App\Models\Purchase::class => ['document.committed', 'purchase'],
        \App\Models\StockAdjustmentDocument::class => ['document.committed', 'stock_adjustment'],
        \App\Models\StockTransfer::class => ['document.committed', 'stock_transfer'],
        \App\Models\CustomerPayment::class => ['document.committed', 'customer_receipt'],
        \App\Models\SupplierPayment::class => ['document.committed', 'supplier_payment'],
        \App\Models\Expense::class => ['document.committed', 'expense'],
        \App\Models\CustomerDebitNote::class => ['document.committed', 'customer_debit_note'],
        \App\Models\InterStoreDocument::class => ['document.committed', 'inter_store_document'],
        \App\Models\StoreTradingLink::class => ['settings.changed', 'trading_link'],
        \App\Models\Product::class => ['master.changed', 'product'],
        \App\Models\Party::class => ['master.changed', 'party'],
        \App\Models\Salesperson::class => ['master.changed', 'salesperson'],
        \App\Models\PriceList::class => ['master.changed', 'price_list'],
        \App\Models\PriceListItem::class => ['master.changed', 'price_list_item'],
        \App\Models\MasterLookup::class => ['master.changed', 'lookup'],
        \App\Models\ProductBatch::class => ['stock.changed', 'batch'],
        \App\Models\HeldBill::class => ['held_bill.changed', 'held_bill'],
        \App\Models\CompanySetting::class => ['settings.changed', 'setting'],
        \App\Models\Counter::class => ['counter.status', 'counter'],
    ];

    public string $at;

    public function __construct(
        public int $storeId,
        public string $kind,
        public string $entity,
        public int $entityId,
        public ?string $number = null,
    ) {
        $this->at = now()->toIso8601String();
    }

    /** @return array<int, PrivateChannel> */
    public function broadcastOn(): array
    {
        return [new PrivateChannel('store.' . $this->storeId)];
    }

    public function broadcastAs(): string
    {
        return 'notice';
    }

    /** @return array{kind:string, entity:string, id:int, number:?string, at:string} */
    public function broadcastWith(): array
    {
        return [
            'kind' => $this->kind,
            'entity' => $this->entity,
            'id' => $this->entityId,
            'number' => $this->number,
            'at' => $this->at,
        ];
    }
}
