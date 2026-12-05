<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/** DOC-007 / DOC-009 / DOC-011: the audit trail for series changes and voids. */
class DocumentSequenceChange extends Model
{
    public $timestamps = false;

    protected $fillable = [
        'store_id',
        'doc_type',
        'financial_year',
        'changed_fields',
        'reason',
        'actor_id',
        'created_at',
    ];

    protected $casts = [
        'changed_fields' => 'array',
        'created_at' => 'datetime',
    ];
}
