<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class SyncEpoch extends Model
{
    protected $table = 'sync_epochs';

    protected $fillable = [
        'store_id',
        'epoch',
        'reason',
        'created_by',
    ];

    protected $casts = [
        'store_id' => 'integer',
        'epoch' => 'integer',
    ];
}