<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * CR-C: the paisa-exact share of one charge that a goods line absorbed. Without these
 * rows a return could not reverse a charge proportionally and the four-way
 * reconciliation could not be proved (specs/02-plan.md 6.2.2).
 */
class PurchaseChargeAllocation extends Model
{
    protected $table = 'purchase_charge_allocations';

    protected $fillable = [
        'store_id',
        'purchase_charge_id',
        'purchase_item_id',
        'batch_id',
        'basis_amount',
        'basis_share',
        'allocated_amount',
        'is_remainder_paisa',
    ];

    protected $casts = [
        'basis_amount' => 'decimal:4',
        'basis_share' => 'decimal:6',
        'allocated_amount' => 'decimal:2',
        'is_remainder_paisa' => 'boolean',
    ];

    /**
     * SQLite enforces this with a trigger. MySQL's foreign keys only tie the allocation to
     * its charge's store, not to the goods line's, and shared hosting may refuse a trigger.
     */
    protected static function booted(): void
    {
        static::saving(function (self $allocation): void {
            $lineStore = Purchase::whereKey(
                PurchaseItem::whereKey($allocation->purchase_item_id)->value('purchase_id')
            )->value('store_id');

            if ($lineStore !== null && (int) $lineStore !== (int) $allocation->store_id) {
                throw new \RuntimeException('CR-C: a charge or allocation cannot cross the store of its purchase');
            }
        });
    }

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }

    public function charge(): BelongsTo
    {
        return $this->belongsTo(PurchaseCharge::class, 'purchase_charge_id');
    }

    public function purchaseItem(): BelongsTo
    {
        return $this->belongsTo(PurchaseItem::class, 'purchase_item_id');
    }

    public function batch(): BelongsTo
    {
        return $this->belongsTo(ProductBatch::class, 'batch_id');
    }
}
