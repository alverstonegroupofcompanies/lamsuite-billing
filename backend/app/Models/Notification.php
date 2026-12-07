<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class Notification extends Model
{
    protected $table = 'notifications';

    protected $fillable = [
        'store_id',
        'user_id',
        'title',
        'message',
        'type',
        'is_read',
        'acknowledged_at',
        'acknowledged_by',
        'escalated_at',
        'recipient_role',
        'data',
    ];

    protected $casts = [
        'is_read' => 'boolean',
        'acknowledged_at' => 'datetime',
        'escalated_at' => 'datetime',
        'data' => 'array',
    ];

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }
}
