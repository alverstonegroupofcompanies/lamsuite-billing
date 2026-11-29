<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class StoreSyncState extends Model
{
    protected $table = 'store_sync_states';

    protected $primaryKey = 'store_id';

    public $incrementing = false;

    protected $keyType = 'int';

    protected $fillable = [
        'store_id',
        'last_seq',
        'epoch',
        'compacted_through_seq',
    ];

    protected $casts = [
        'store_id' => 'integer',
        'last_seq' => 'integer',
        'epoch' => 'integer',
        'compacted_through_seq' => 'integer',
    ];
}