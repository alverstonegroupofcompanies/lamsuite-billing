<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class SyncEntityAlias extends Model
{
    protected $table = 'sync_entity_aliases';

    protected $fillable = [
        'store_id',
        'entity_type',
        'from_id',
        'to_id',
        'reason',
    ];

    protected $casts = [
        'store_id' => 'integer',
    ];
}