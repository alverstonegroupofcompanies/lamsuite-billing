<?php

namespace App\Models;

use App\Models\Concerns\AnnouncesStoreChange;

use Illuminate\Database\Eloquent\Model;

class CustomerDebitNote extends Model
{
    use AnnouncesStoreChange;

    protected $table = 'customer_debit_notes';

    protected $fillable = [
        'store_id',
        'external_id',
        'debit_note_number',
        'debit_note_date',
        'received_date',
        'customer_id',
        'customer_name',
        'customer_gstin',
        'customer_phone',
        'place_of_supply',
        'customer_dn_amount',
        'our_calculated_amount',
        'variance',
        'credit_note_option',
        'status',
        'payload',
        'created_by',
    ];

    protected $casts = [
        'debit_note_date' => 'date',
        'received_date' => 'date',
        'customer_dn_amount' => 'decimal:2',
        'our_calculated_amount' => 'decimal:2',
        'variance' => 'decimal:2',
        'payload' => 'array',
    ];
}
