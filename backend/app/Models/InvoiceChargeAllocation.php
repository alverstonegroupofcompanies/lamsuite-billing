<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * The paisa-exact share of an invoice charge attributed to one goods line (EXP-02/PUR-002).
 */
class InvoiceChargeAllocation extends Model
{
    protected $table = 'invoice_charge_allocations';

    protected $fillable = [
        'store_id',
        'invoice_charge_id',
        'invoice_item_id',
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

    public function charge(): BelongsTo
    {
        return $this->belongsTo(InvoiceCharge::class, 'invoice_charge_id');
    }

    public function item(): BelongsTo
    {
        return $this->belongsTo(InvoiceItem::class, 'invoice_item_id');
    }
}