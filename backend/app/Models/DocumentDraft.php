<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * ONL-003 — the cart as the cashier left it, held by the server under a
 * temporary id. A draft carries no document number.
 */
class DocumentDraft extends Model
{
    public $incrementing = false;
    protected $keyType = 'string';

    public const OPEN = 'open';
    public const DISCARDED = 'discarded';

    protected $fillable = [
        'id',
        'store_id',
        'counter_id',
        'kind',
        'payload',
        'items_count',
        'grand_total',
        'customer_name',
        'salesperson_name',
        'version',
        'status',
        'expires_at',
    ];

    protected $casts = [
        'payload' => 'array',
        'items_count' => 'integer',
        'grand_total' => 'decimal:2',
        'version' => 'integer',
        'expires_at' => 'datetime',
    ];

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }

    public function isExpired(): bool
    {
        return $this->expires_at !== null && $this->expires_at->isPast();
    }
}
