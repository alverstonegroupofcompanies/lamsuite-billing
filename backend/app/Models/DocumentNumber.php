<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * DOC-008 / DOC-009: every number ever issued, including cancelled ones, so a
 * gap can be told apart from a cancellation and no serial is silently reused.
 */
class DocumentNumber extends Model
{
    public const STATUS_ISSUED = 'issued';
    public const STATUS_CANCELLED = 'cancelled';
    public const STATUS_VOIDED = 'voided';

    protected $fillable = [
        'store_id',
        'doc_type',
        'financial_year',
        'serial',
        'number',
        'document_table',
        'document_id',
        'document_date',
        'issued_at',
        'status',
        'legacy',
        'void_reason',
        'actor_id',
    ];

    protected $casts = [
        'serial' => 'integer',
        'document_date' => 'date:Y-m-d',
        'issued_at' => 'datetime',
        'legacy' => 'boolean',
    ];

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }
}
