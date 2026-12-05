<?php

namespace App\Models;

use App\Models\Concerns\AnnouncesStoreChange;

use App\Models\Concerns\EmitsSyncChange;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class PriceListItem extends Model
{
    use EmitsSyncChange, AnnouncesStoreChange;

    protected $fillable = [
        'price_list_id',
        'product_id',
        'rate',
        'discount_percent',
        'min_qty',
    ];

    protected $casts = [
        'rate' => 'decimal:2',
        'discount_percent' => 'decimal:2',
        'min_qty' => 'integer',
    ];

    public function priceList(): BelongsTo
    {
        return $this->belongsTo(PriceList::class);
    }

    public function product(): BelongsTo
    {
        return $this->belongsTo(Product::class);
    }
}
