<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class InterStoreDocumentLine extends Model
{
    protected $table = 'inter_store_document_lines';

    protected $fillable = [
        'document_id',
        'source_invoice_item_id',
        'seller_product_id',
        'seller_product_name',
        'seller_barcode',
        'seller_hsn',
        'batch_no',
        'expiry_date',
        'mfg_date',
        'mrp',
        'qty',
        'free_qty',
        'loose_qty',
        'free_loose_qty',
        'units_per_pack',
        'unit_name',
        'sub_unit_name',
        'unit_price',
        'discount_percent',
        'discount_amount',
        'gst_percent',
        'cess_percent',
        'taxable_amount',
        'tax_amount',
        'total_amount',
        'buyer_product_id',
        'mapping_source',
        'accepted_qty',
        'rejected_qty',
        'reject_reason',
        'conversion_note',
    ];

    protected $casts = [
        'expiry_date' => 'date:Y-m-d',
        'mfg_date' => 'date:Y-m-d',
        'mrp' => 'decimal:2',
        'qty' => 'decimal:3',
        'free_qty' => 'decimal:3',
        'loose_qty' => 'decimal:3',
        'free_loose_qty' => 'decimal:3',
        'units_per_pack' => 'integer',
        'unit_price' => 'decimal:2',
        'discount_percent' => 'decimal:2',
        'discount_amount' => 'decimal:2',
        'gst_percent' => 'decimal:2',
        'cess_percent' => 'decimal:2',
        'taxable_amount' => 'decimal:2',
        'tax_amount' => 'decimal:2',
        'total_amount' => 'decimal:2',
        'accepted_qty' => 'decimal:3',
        'rejected_qty' => 'decimal:3',
    ];

    public function document(): BelongsTo
    {
        return $this->belongsTo(InterStoreDocument::class, 'document_id');
    }

    public function buyerProduct(): BelongsTo
    {
        return $this->belongsTo(Product::class, 'buyer_product_id');
    }

    /** Base units on the seller's line (packs + free) × pack size + loose. */
    public function sellerBaseUnits(): float
    {
        return ((float) $this->qty + (float) $this->free_qty) * max(1, (int) $this->units_per_pack)
            + (float) $this->loose_qty + (float) $this->free_loose_qty;
    }

    // accepted_qty / rejected_qty are counted in the same BASE units, so a
    // decision survives a buyer pack size that differs from the seller's.
}