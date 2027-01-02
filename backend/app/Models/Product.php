<?php

namespace App\Models;

use App\Models\Concerns\AnnouncesStoreChange;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Product extends Model
{
    use AnnouncesStoreChange;

    protected $table = 'products';

    protected $fillable = [
        'store_id',
        'barcode',
        'name',
        'print_name',
        'generic_name',
        'hsn_sac_code',
        'category_id',
        'brand_id',
        'manufacturer_id',
        'unit_id',
        'mrp',
        'sel_rate',
        'ptr',
        'pts',
        'ptss',
        'gst_percent',
        'units_per_pack',
        'allow_loose_sale',
        'loose_only',
        'rack_location',
        'shelf_location',
        'reorder_level',
        'current_stock',
        'is_active',
        'external_id',
        'drug_schedule_id',
        'schedule_code',
        'unit_name',
        'sub_unit_name',
        'precision',
        'loose_mrp',
        'loose_selling_rate',
        'strength',
        'secondary_barcodes',
        'version',
    ];

    protected $casts = [
        'mrp' => 'decimal:2',
        'sel_rate' => 'decimal:2',
        'ptr' => 'decimal:2',
        'pts' => 'decimal:2',
        'ptss' => 'decimal:2',
        'gst_percent' => 'decimal:2',
        'reorder_level' => 'decimal:2',
        'current_stock' => 'decimal:2',
        'loose_mrp' => 'decimal:2',
        'loose_selling_rate' => 'decimal:2',
        'is_active' => 'boolean',
        'allow_loose_sale' => 'boolean',
        'loose_only' => 'boolean',
        'secondary_barcodes' => 'array',
        'version' => 'integer',
        'units_per_pack' => 'integer',
        'precision' => 'integer',
    ];

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }

    public function batches(): HasMany
    {
        return $this->hasMany(ProductBatch::class)->orderByRaw('expiry_date IS NULL')->orderBy('expiry_date', 'asc');
    }
}
