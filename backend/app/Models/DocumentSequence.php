<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** DOC-001: one row per store, document type and financial year. */
class DocumentSequence extends Model
{
    protected $fillable = [
        'store_id',
        'doc_type',
        'financial_year',
        'prefix',
        'padding',
        'pad_zeros',
        'start_number',
        'next_number',
        'locked_at',
        'version',
    ];

    protected $casts = [
        'padding' => 'integer',
        'pad_zeros' => 'boolean',
        'start_number' => 'integer',
        'next_number' => 'integer',
        'locked_at' => 'datetime',
        'version' => 'integer',
    ];

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }
}
