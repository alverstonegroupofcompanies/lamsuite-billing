<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

/**
 * EXP-02: one income-ledger line billed on an invoice. Stored exactly as the shared tax engine
 * priced it, including the assessable switch it was priced under, so editing the ledger later
 * cannot restate a bill that has already been printed.
 */
class InvoiceCharge extends Model
{
    protected $table = 'invoice_charges';

    protected $fillable = [
        'store_id',
        'invoice_id',
        'external_id',
        'seq',
        'head_code',
        'head_name',
        'note',
        'spread_method',
        'spread_basis_used',
        'include_in_assessable',
        'place_of_supply',
        'sac_code',
        'amount',
        'gst_percent',
        'taxable_amount',
        'cgst_amount',
        'sgst_amount',
        'igst_amount',
        'cess_amount',
        'total_amount',
        'allocated_amount',
        'reversed_amount',
        'source',
        'created_by',
    ];

    protected $casts = [
        'seq' => 'integer',
        'include_in_assessable' => 'boolean',
        'amount' => 'decimal:2',
        'gst_percent' => 'decimal:2',
        'taxable_amount' => 'decimal:2',
        'cgst_amount' => 'decimal:2',
        'sgst_amount' => 'decimal:2',
        'igst_amount' => 'decimal:2',
        'cess_amount' => 'decimal:2',
        'total_amount' => 'decimal:2',
        'allocated_amount' => 'decimal:2',
        'reversed_amount' => 'decimal:2',
    ];

    public function invoice(): BelongsTo
    {
        return $this->belongsTo(Invoice::class);
    }

    public function allocations(): HasMany
    {
        return $this->hasMany(InvoiceChargeAllocation::class);
    }

    public function isInAssessableValue(): bool
    {
        return (bool) $this->include_in_assessable;
    }
}