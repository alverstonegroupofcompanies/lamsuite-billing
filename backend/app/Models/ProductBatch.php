<?php

namespace App\Models;

use App\Models\Concerns\AnnouncesStoreChange;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class ProductBatch extends Model
{
    use AnnouncesStoreChange;

    protected $table = 'product_batches';

    protected $fillable = [
        'store_id',
        'product_id',
        'batch_no',
        'mfg_date',
        'expiry_date',
        'stock_qty',
        'mrp',
        'purchase_rate',
        'selling_rate',
        'units_per_pack',
        'rack_location',
        'shelf_location',
        'landed_cost_rate',
        'external_id',
        'version',
    ];

    protected $casts = [
        'expiry_date' => 'date:Y-m-d',
        'mfg_date' => 'date:Y-m-d',
        'stock_qty' => 'decimal:2',
        'mrp' => 'decimal:2',
        'purchase_rate' => 'decimal:2',
        'selling_rate' => 'decimal:2',
        'units_per_pack' => 'integer',
        'landed_cost_rate' => 'decimal:4',
        'version' => 'integer',
    ];

    public function product(): BelongsTo
    {
        return $this->belongsTo(Product::class);
    }

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }
}
