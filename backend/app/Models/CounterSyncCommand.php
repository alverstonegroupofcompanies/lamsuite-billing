<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * SYN-002: a targeted (one type) or full resync the owner asked a counter to
 * run. Delivered on the counter's heartbeat; the counter acknowledges start and
 * finish against this row.
 */
class CounterSyncCommand extends Model
{
    protected $table = 'counter_sync_commands';

    protected $fillable = [
        'store_id',
        'counter_id',
        'entity_type',
        'status',
        'requested_by',
        'requested_at',
        'started_at',
        'finished_at',
        'outcome',
    ];

    protected $casts = [
        'store_id' => 'integer',
        'counter_id' => 'integer',
        'requested_by' => 'integer',
        'requested_at' => 'datetime',
        'started_at' => 'datetime',
        'finished_at' => 'datetime',
    ];

    public function counter(): BelongsTo
    {
        return $this->belongsTo(Counter::class);
    }

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }
}