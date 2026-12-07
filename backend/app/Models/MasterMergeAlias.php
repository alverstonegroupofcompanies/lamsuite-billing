<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class MasterMergeAlias extends Model
{
    protected $table = 'master_merge_aliases';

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
