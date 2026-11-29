<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class ChangeLog extends Model
{
    protected $table = 'change_log';

    public $timestamps = false;

    protected $fillable = [
        'store_id',
        'seq',
        'entity_type',
        'entity_id',
        'op',
        'version',
        'changed_fields',
        'payload',
        'occurred_at',
        'actor_type',
        'actor_id',
        'sync_epoch',
        'created_at',
    ];

    protected $casts = [
        'store_id' => 'integer',
        'seq' => 'integer',
        'version' => 'integer',
        'changed_fields' => 'array',
        'payload' => 'array',
        'occurred_at' => 'datetime',
        'sync_epoch' => 'integer',
    ];

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }

    public function scopeForStore($query, int $storeId)
    {
        return $query->where('store_id', $storeId);
    }

    public function scopeAfter($query, int $seq)
    {
        return $query->where('seq', '>', $seq);
    }
}