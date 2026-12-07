<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class CreditNotificationLog extends Model
{
    protected $table = 'credit_notification_logs';

    protected $fillable = [
        'store_id',
        'customer_id',
        'invoice_id',
        'stage',
        'channel',
        'recipient_type',
        'recipient_ref',
        'status',
        'sent_at',
        'deferred_until',
        'dedup_key',
        'payload',
    ];

    protected $casts = [
        'sent_at' => 'datetime',
        'deferred_until' => 'datetime',
        'payload' => 'array',
    ];
}
