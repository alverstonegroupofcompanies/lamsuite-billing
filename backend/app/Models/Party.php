<?php

namespace App\Models;

use App\Models\Concerns\AnnouncesStoreChange;

use App\Models\Concerns\EmitsSyncChange;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Party extends Model
{
    use EmitsSyncChange, AnnouncesStoreChange;

    protected $table = 'parties';

    protected $fillable = [
        'store_id',
        'type',
        'name',
        'phone',
        'email',
        'gstin',
        'pan',
        'price_list_id',
        'address',
        'state_code',
        'credit_limit',
        'default_discount_percent',
        'opening_balance',
        'current_balance',
        'reg_no',
        'meta',
        'is_active',
        'version',
        'external_id',
    ];

    protected $casts = [
        'credit_limit' => 'decimal:2',
        'default_discount_percent' => 'decimal:2',
        'opening_balance' => 'decimal:2',
        'current_balance' => 'decimal:2',
        'is_active' => 'boolean',
        'meta' => 'array',
        'version' => 'integer',
    ];

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }

    public function priceList(): BelongsTo
    {
        return $this->belongsTo(PriceList::class);
    }

    public function invoices(): HasMany
    {
        return $this->hasMany(Invoice::class, 'customer_id');
    }

    public function purchases(): HasMany
    {
        return $this->hasMany(Purchase::class, 'supplier_id');
    }
}
