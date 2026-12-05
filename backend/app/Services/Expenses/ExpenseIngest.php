<?php

namespace App\Services\Expenses;

use App\Models\Expense;
use App\Services\DocumentNumbering\DocumentTypes;
use App\Services\DocumentNumbering\NumberAllocator;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;

/**
 * EXP-01 — one way an expense from a till lands on the server, whether it came
 * through the counter route or the offline sync queue.
 *
 * The replay key is the till's own document id (`external_id`). The number is
 * always the store's expense series (DOC-001); a number a till printed is never
 * kept. A till too old to send its id is still replay-safe: the number it
 * printed with the same head, amount and date is the same expense; anything
 * else is a new one.
 */
class ExpenseIngest
{
    /**
     * @param array<string,mixed> $attributes expense columns other than store, number and external id
     */
    public function upsert(int $storeId, array $attributes, ?string $externalId, ?string $tillNumber): Expense
    {
        $externalId = $this->clean($externalId);
        $tillNumber = $this->clean($tillNumber);

        if ($externalId !== null) {
            $existing = Expense::where('store_id', $storeId)->where('external_id', $externalId)->first();
            if ($existing) {
                $existing->update($attributes);
                return $existing;
            }

            return $this->create($storeId, $attributes, $externalId);
        }

        // An old till that sends only the number it printed: that number is its
        // identity for a replay, never the expense's book number.
        if ($tillNumber !== null) {
            $legacyId = 'exp_num_' . $tillNumber;
            $existing = Expense::where('store_id', $storeId)->where('external_id', $legacyId)->first();

            if (!$existing) {
                return $this->create($storeId, $attributes, $legacyId);
            }
            if ($this->sameDocument($existing, $attributes)) {
                return $existing;
            }
        }

        return $this->create($storeId, $attributes, null);
    }

    /**
     * DOC-001 / DOC-002: every expense takes the next number of the store's
     * expense series inside the transaction that files it, so a failed save
     * consumes nothing. The voucher is numbered on the day it is recorded; the
     * expense date is a business field and never reorders the book.
     *
     * @param array<string,mixed> $attributes
     */
    private function create(int $storeId, array $attributes, ?string $externalId): Expense
    {
        try {
            return DB::transaction(function () use ($storeId, $attributes, $externalId) {
                $allocator = app(NumberAllocator::class);
                $allocation = $allocator->reserve($storeId, DocumentTypes::EXPENSE, now()->toDateString(), [
                    'document_table' => 'expenses',
                ]);

                $expense = Expense::create($attributes + [
                    'store_id' => $storeId,
                    'expense_number' => $allocation->number,
                    'external_id' => $externalId,
                ]);

                $allocator->attach($allocation, 'expenses', (int) $expense->id);

                return $expense;
            });
        } catch (QueryException $e) {
            // Two deliveries of the same document raced; the other one won and
            // this transaction, number included, rolled back.
            if ($externalId !== null) {
                $winner = Expense::where('store_id', $storeId)->where('external_id', $externalId)->first();
                if ($winner) {
                    return $winner;
                }
            }
            throw $e;
        }
    }

    /** @param array<string,mixed> $attributes */
    private function sameDocument(Expense $existing, array $attributes): bool
    {
        $date = isset($attributes['expense_date']) ? substr((string) $attributes['expense_date'], 0, 10) : null;

        return trim((string) $existing->expense_head) === trim((string) ($attributes['expense_head'] ?? ''))
            && abs((float) $existing->amount - (float) ($attributes['amount'] ?? 0)) < 0.005
            && ($date === null || optional($existing->expense_date)->toDateString() === $date);
    }

    private function clean(?string $value): ?string
    {
        $value = trim((string) $value);

        return $value === '' ? null : $value;
    }
}
