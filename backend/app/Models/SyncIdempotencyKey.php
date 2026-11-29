<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class SyncIdempotencyKey extends Model
{
    protected $table = 'sync_idempotency_keys';

    protected $fillable = [
        'store_id',
        'idempotency_key',
        'entity_type',
        'entity_id',
        'request_hash',
        'response',
        'status',
        'expires_at',
    ];

    protected $casts = [
        'store_id' => 'integer',
        'response' => 'array',
        'expires_at' => 'datetime',
    ];
}