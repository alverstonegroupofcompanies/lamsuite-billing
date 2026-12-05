<?php

namespace App\Models;

use App\Models\Concerns\AnnouncesStoreChange;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class CustomerPayment extends Model
{
    use AnnouncesStoreChange;

    protected $table = 'customer_payments';

    protected $fillable = [
        'store_id',
        'document_number',
        'customer_id',
        'amount',
        'payment_mode',
        'reference_no',
        'notes',
        'payment_date',
        'idempotency_key',
        'created_by',
    ];

    protected $casts = [
        'amount' => 'decimal:2',
        'payment_date' => 'date',
    ];

    public function store(): BelongsTo
    {
        return $this->belongsTo(Store::class);
    }

    public function customer(): BelongsTo
    {
        return $this->belongsTo(Party::class, 'customer_id');
    }

    public function creator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }
}
