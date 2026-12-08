<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class CounterToken extends Model
{
    protected $fillable = [
        'store_id',
        'counter_id',
        'device_id',
        'token_hash',
        'expires_at',
        'last_used_at',
        'revoked_at',
        'revoked_reason',
        'created_by',
    ];

    protected $hidden = [
        'token_hash',
    ];

    protected $casts = [
        'expires_at' => 'datetime',
        'last_used_at' => 'datetime',
        'revoked_at' => 'datetime',
    ];

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }

    public function counter(): BelongsTo
    {
        return $this->belongsTo(Counter::class);
    }

    public function device(): BelongsTo
    {
        return $this->belongsTo(Device::class);
    }

    public function isExpired(): bool
    {
        return $this->expires_at !== null && $this->expires_at->isPast();
    }

    public function isRevoked(): bool
    {
        return $this->revoked_at !== null;
    }

    public function remainingDays(): ?int
    {
        if ($this->expires_at === null) {
            return null;
        }
        return (int) now()->startOfDay()->diffInDays($this->expires_at->copy()->startOfDay(), false);
    }

    public function isExpiringSoon(int $days = 7): bool
    {
        $remaining = $this->remainingDays();
        return $remaining !== null && $remaining >= 0 && $remaining <= $days;
    }
}
