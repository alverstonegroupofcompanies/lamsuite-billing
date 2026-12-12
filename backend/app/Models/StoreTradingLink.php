<?php

namespace App\Models;

use App\Models\Concerns\AnnouncesStoreChange;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class StoreTradingLink extends Model
{
    use AnnouncesStoreChange;

    protected function noticeStoreIds(): array
    {
        return $this->storeIds();
    }
    protected $table = 'store_trading_links';

    public const RATE_RULES = ['seller_rate', 'buyer_mrp'];

    protected $fillable = [
        'seller_store_id',
        'buyer_store_id',
        'seller_party_id',
        'buyer_party_id',
        'enabled',
        'auto_accept',
        'buyer_rate_rule',
        'mismatch_tolerance_paise',
        'notify_on_send',
        'notify_on_post',
        'notify_on_return',
        'status',
        'unlinked_at',
        'created_by',
        'version',
    ];

    protected $casts = [
        'enabled' => 'boolean',
        'auto_accept' => 'boolean',
        'mismatch_tolerance_paise' => 'integer',
        'notify_on_send' => 'boolean',
        'notify_on_post' => 'boolean',
        'notify_on_return' => 'boolean',
        'unlinked_at' => 'datetime',
        'version' => 'integer',
    ];

    public function sellerStore(): BelongsTo
    {
        return $this->belongsTo(Store::class, 'seller_store_id');
    }

    public function buyerStore(): BelongsTo
    {
        return $this->belongsTo(Store::class, 'buyer_store_id');
    }

    /** The buyer store as a customer of the seller. */
    public function sellerParty(): BelongsTo
    {
        return $this->belongsTo(Party::class, 'seller_party_id');
    }

    /** The seller store as a supplier of the buyer. */
    public function buyerParty(): BelongsTo
    {
        return $this->belongsTo(Party::class, 'buyer_party_id');
    }

    public function documents(): HasMany
    {
        return $this->hasMany(InterStoreDocument::class, 'link_id');
    }

    public function isActive(): bool
    {
        return $this->status === 'active';
    }

    /** @return list<int> */
    public function storeIds(): array
    {
        return [(int) $this->seller_store_id, (int) $this->buyer_store_id];
    }

    public function involvesStore(int $storeId): bool
    {
        return in_array($storeId, $this->storeIds(), true);
    }
}