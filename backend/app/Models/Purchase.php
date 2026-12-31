<?php

namespace App\Models;

use App\Models\Concerns\AnnouncesStoreChange;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Purchase extends Model
{
    use AnnouncesStoreChange;

    protected $table = 'purchases';

    protected $fillable = [
        'store_id',
        'external_id',
        'bill_key',
        'supplier_id',
        'supplier_name',
        'supplier_gstin',
        'invoice_number',
        'document_number',
        'supplier_invoice_no',
        'counter_id',
        'counter_code',
        'invoice_date',
        'expected_delivery_date',
        'payment_type',
        'source_order_id',
        'module_key',
        'subtotal',
        'tax_total',
        'cgst_total',
        'sgst_total',
        'igst_total',
        'cess_total',
        'is_interstate',
        'is_rcm',
        'itc_eligibility',
        'freight_charges',
        'bill_discount_type',
        'bill_discount',
        'place_of_supply',
        'round_off',
        'grand_total',
        'paid_amount',
        'status',
        'cancel_reason',
        'notes',
        'version',
    ];

    protected $casts = [
        'invoice_date' => 'date:Y-m-d',
        'expected_delivery_date' => 'date:Y-m-d',
        'subtotal' => 'decimal:2',
        'tax_total' => 'decimal:2',
        'cgst_total' => 'decimal:2',
        'sgst_total' => 'decimal:2',
        'igst_total' => 'decimal:2',
        'cess_total' => 'decimal:2',
        'is_interstate' => 'boolean',
        'is_rcm' => 'boolean',
        'freight_charges' => 'decimal:2',
        'bill_discount' => 'decimal:2',
        'round_off' => 'decimal:2',
        'grand_total' => 'decimal:2',
        'paid_amount' => 'decimal:2',
        'version' => 'integer',
    ];

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }

    public function supplier(): BelongsTo
    {
        return $this->belongsTo(Party::class, 'supplier_id');
    }

    public function items(): HasMany
    {
        return $this->hasMany(PurchaseItem::class);
    }

    /**
     * Charge lines belong to the purchase aggregate (CR-C / PUR-017): they are never
     * queued, pushed or deleted independently of this bill.
     */
    public function charges(): HasMany
    {
        return $this->hasMany(PurchaseCharge::class)->orderBy('seq');
    }
}
