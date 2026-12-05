<?php

namespace App\Models;

use App\Models\Concerns\AnnouncesStoreChange;

use App\Models\Concerns\EmitsSyncChange;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class MasterLookup extends Model
{
    use EmitsSyncChange, AnnouncesStoreChange;

    protected $table = 'master_lookups';

    protected $fillable = [
        'store_id',
        'type',
        'code',
        'name',
        'description',
        'config',
        'is_active',
    ];

    protected $casts = [
        'config' => 'array',
        'is_active' => 'boolean',
    ];

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }
}
