<?php

namespace App\Models;

use App\Models\Concerns\AnnouncesStoreChange;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class StockTransfer extends Model
{
    use AnnouncesStoreChange;

    /** ONL-012: a transfer moves stock in both stores, so both hear of it. */
    protected function noticeStoreIds(): array
    {
        return array_values(array_filter([
            (int) $this->getAttribute('from_store_id'),
            (int) $this->getAttribute('to_store_id'),
        ]));
    }

    protected $table = 'stock_transfers';

    protected $fillable = [
        'from_store_id',
        'to_store_id',
        'transfer_number',
        'status',
        'notes',
        'created_by',
        'approved_by',
        'received_at',
    ];

    protected $casts = [
        'received_at' => 'datetime',
    ];

    public function fromStore(): BelongsTo
    {
        return $this->belongsTo(Store::class, 'from_store_id');
    }

    public function toStore(): BelongsTo
    {
        return $this->belongsTo(Store::class, 'to_store_id');
    }

    public function creator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }

    public function approver(): BelongsTo
    {
        return $this->belongsTo(User::class, 'approved_by');
    }

    public function items(): HasMany
    {
        return $this->hasMany(StockTransferItem::class);
    }
}
