<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class OrganizationCreditSetting extends Model
{
    protected $table = 'organization_credit_settings';

    protected $fillable = [
        'owner_user_id',
        'settings',
        'locked_fields',
        'version',
        'updated_by',
    ];

    protected $casts = [
        'settings' => 'array',
        'locked_fields' => 'array',
        'version' => 'integer',
    ];
}
