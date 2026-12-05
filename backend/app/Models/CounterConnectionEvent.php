<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** DEV-002: measured connection drops and failed requests, never fabricated. */
class CounterConnectionEvent extends Model
{
    public const KIND_DISCONNECT = 'disconnect';
    public const KIND_RECONNECT = 'reconnect';
    public const KIND_REQUEST_FAILED = 'request_failed';
    public const KIND_UNCERTAIN_RESOLVED = 'uncertain_resolved';

    public $timestamps = false;

    protected $fillable = [
        'store_id',
        'counter_id',
        'kind',
        'detail',
        'occurred_at',
        'created_at',
    ];

    protected $casts = [
        'detail' => 'array',
        'occurred_at' => 'datetime',
        'created_at' => 'datetime',
    ];

    public function counter(): BelongsTo
    {
        return $this->belongsTo(Counter::class);
    }
}
