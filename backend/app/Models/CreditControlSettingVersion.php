<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class CreditControlSettingVersion extends Model
{
    public $timestamps = false;

    protected $table = 'credit_control_setting_versions';

    protected $fillable = [
        'store_id',
        'owner_user_id',
        'version',
        'snapshot',
        'locked_fields',
        'changed_by',
        'reason',
        'created_at',
    ];

    protected $casts = [
        'version' => 'integer',
        'snapshot' => 'array',
        'locked_fields' => 'array',
        'created_at' => 'datetime',
    ];
}
