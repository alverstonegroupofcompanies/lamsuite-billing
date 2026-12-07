<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class CreditOverride extends Model
{
    protected $table = 'credit_overrides';

    protected $fillable = [
        'store_id',
        'customer_id',
        'counter_id',
        'approver_id',
        'approver_name',
        'override_type',
        'valid_until',
        'document_external_id',
        'invoice_id',
        'invoice_number',
        'reason',
        'overdue_amount_at_override',
        'status',
        'revoked_by',
        'revoked_at',
    ];

    protected $casts = [
        'valid_until' => 'date:Y-m-d',
        'overdue_amount_at_override' => 'decimal:2',
        'revoked_at' => 'datetime',
    ];

    public function customer(): BelongsTo
    {
        return $this->belongsTo(Party::class, 'customer_id');
    }

    public function approver(): BelongsTo
    {
        return $this->belongsTo(User::class, 'approver_id');
    }
}
