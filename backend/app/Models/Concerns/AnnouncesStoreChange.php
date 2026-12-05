<?php

namespace App\Models\Concerns;

use App\Events\StoreNotice;

/**
 * ONL-012: a model that tells its store's clients it changed. The event is
 * dispatched after commit (StoreNotice implements ShouldDispatchAfterCommit),
 * so a write that rolls back announces nothing.
 *
 * The kind and entity come from StoreNotice::KINDS_BY_MODEL. A model whose
 * store is not a plain `store_id` column overrides noticeStoreIds().
 */
trait AnnouncesStoreChange
{
    public static function bootAnnouncesStoreChange(): void
    {
        static::saved(fn ($model) => $model->announceStoreChange());
        static::deleted(fn ($model) => $model->announceStoreChange());
    }

    /** @return list<int> */
    protected function noticeStoreIds(): array
    {
        $id = (int) $this->getAttribute('store_id');

        return $id > 0 ? [$id] : [];
    }

    /** The document number a client can show, if this model is a numbered document. */
    protected function noticeNumber(): ?string
    {
        foreach (['invoice_number', 'document_number', 'transfer_number', 'expense_number', 'debit_note_number', 'payment_number'] as $column) {
            $value = $this->getAttribute($column);
            if (is_string($value) && $value !== '') {
                return $value;
            }
        }

        return null;
    }

    public function announceStoreChange(): void
    {
        $mapping = StoreNotice::KINDS_BY_MODEL[static::class] ?? null;
        if ($mapping === null) {
            return;
        }

        [$kind, $entity] = $mapping;

        foreach (array_unique($this->noticeStoreIds()) as $storeId) {
            StoreNotice::dispatch($storeId, $kind, $entity, (int) $this->getKey(), $this->noticeNumber());
        }
    }
}
