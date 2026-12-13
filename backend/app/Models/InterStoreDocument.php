<?php

namespace App\Models;

use App\Models\Concerns\AnnouncesStoreChange;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class InterStoreDocument extends Model
{
    use AnnouncesStoreChange;

    public const STATUSES = [
        'sent', 'received', 'in_review', 'accepted', 'partially_accepted',
        'rejected', 'posted', 'returned', 'cancelled',
    ];

    /** Statuses that still owe somebody a decision — they block unlinking. */
    public const PENDING_STATUSES = ['sent', 'received', 'in_review', 'accepted', 'partially_accepted'];

    public const TERMINAL_STATUSES = ['posted', 'rejected', 'cancelled', 'returned'];

    protected $table = 'inter_store_documents';

    protected $fillable = [
        'link_id',
        'kind',
        'source_invoice_id',
        'source_purchase_id',
        'target_purchase_id',
        'target_return_id',
        'original_document_id',
        'status',
        'seller_invoice_number',
        'seller_invoice_date',
        'seller_subtotal',
        'seller_tax_total',
        'seller_grand_total',
        'buyer_purchase_number',
        'buyer_grand_total',
        'mismatch_paise',
        'mismatch_reason',
        'reject_reason',
        'cancel_reason',
        'idempotency_key',
        'sent_by',
        'sent_at',
        'received_at',
        'decided_by',
        'decided_at',
        'posted_by',
        'posted_at',
        'cancelled_by',
        'cancelled_at',
        'created_by',
        'version',
    ];

    protected $casts = [
        'seller_invoice_date' => 'date:Y-m-d',
        'seller_subtotal' => 'decimal:2',
        'seller_tax_total' => 'decimal:2',
        'seller_grand_total' => 'decimal:2',
        'buyer_grand_total' => 'decimal:2',
        'mismatch_paise' => 'integer',
        'sent_at' => 'datetime',
        'received_at' => 'datetime',
        'decided_at' => 'datetime',
        'posted_at' => 'datetime',
        'cancelled_at' => 'datetime',
        'version' => 'integer',
    ];

    /** IST-016: both stores of the pair hear about every transition. */
    protected function noticeStoreIds(): array
    {
        $link = $this->link;

        return $link ? $link->storeIds() : [];
    }

    protected function noticeNumber(): ?string
    {
        return $this->seller_invoice_number;
    }

    public function link(): BelongsTo
    {
        return $this->belongsTo(StoreTradingLink::class, 'link_id');
    }

    public function lines(): HasMany
    {
        return $this->hasMany(InterStoreDocumentLine::class, 'document_id');
    }

    public function sourceInvoice(): BelongsTo
    {
        return $this->belongsTo(Invoice::class, 'source_invoice_id');
    }

    public function targetPurchase(): BelongsTo
    {
        return $this->belongsTo(Purchase::class, 'target_purchase_id');
    }

    public function originalDocument(): BelongsTo
    {
        return $this->belongsTo(self::class, 'original_document_id');
    }

    public function returnRequests(): HasMany
    {
        return $this->hasMany(self::class, 'original_document_id')->where('kind', 'return_request');
    }

    public function isPending(): bool
    {
        return in_array($this->status, self::PENDING_STATUSES, true);
    }
}