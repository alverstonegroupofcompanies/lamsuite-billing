<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * A browser signed into one store's web POS with an admin access key. It is not
 * a counter and not a workstation: nothing is added to either roster.
 */
class AdminWebSession extends Model
{
    /** What a document filed from such a session carries in place of a counter code. */
    public const COUNTER_CODE = 'ADMIN';
    public const COUNTER_NAME = 'Admin access';
    public const TOKEN_PREFIX = 'lsa_';
    public const SESSION_DAYS = 7;

    protected $fillable = [
        'store_id', 'activation_key_id', 'token_hash', 'device_uuid', 'device_name',
        'ip_address', 'expires_at', 'last_used_at', 'revoked_at', 'created_by',
    ];

    protected $hidden = ['token_hash'];

    protected $casts = [
        'expires_at' => 'datetime',
        'last_used_at' => 'datetime',
        'revoked_at' => 'datetime',
    ];

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }
}
