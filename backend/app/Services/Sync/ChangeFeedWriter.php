<?php

namespace App\Services\Sync;

use App\Models\ChangeLog;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\DB;

/**
 * Appends one row to the store's change feed. The caller's write and this row
 * belong together: when the write is in a transaction, both commit or neither.
 */
class ChangeFeedWriter
{
    /** Names that must never appear in a feed payload or a changed-field list. */
    private const SENSITIVE_FIELDS = ['pin', 'pin_hash', 'password', 'remember_token'];

    public function record(Model $model, string $op, ?array $changedFields = null, array $meta = []): ?ChangeLog
    {
        $type = SyncEntityRegistry::typeForModel($model);
        if ($type === null) {
            return null;
        }

        $storeId = $this->storeIdForModel($model);
        if ($storeId === null) {
            return null;
        }

        $changedFields = $changedFields === null
            ? null
            : array_values(array_diff($changedFields, self::SENSITIVE_FIELDS, ['updated_at', 'version']));

        $payload = $op === 'deleted' ? null : $this->payloadFor($model);

        return $this->append(
            $storeId,
            $type,
            (string) $model->getKey(),
            $op,
            (int) ($model->getAttribute('version') ?? 1),
            $payload ?: null,
            $changedFields,
            $meta
        );
    }

    /** The row as a till may see it: hidden attributes and credentials stripped. */
    public function payloadFor(Model $model): array
    {
        return array_diff_key($model->toArray(), array_flip(self::SENSITIVE_FIELDS));
    }

    /** A merge is not an edit: the loser is aliased, and no row body travels with it. */
    public function recordMerge(Model $model, string $intoId, array $meta = []): ?ChangeLog
    {
        $type = SyncEntityRegistry::typeForModel($model);
        $storeId = $this->storeIdForModel($model);
        if ($type === null || $storeId === null) {
            return null;
        }

        return $this->append(
            $storeId,
            $type,
            (string) $model->getKey(),
            'merged',
            (int) ($model->getAttribute('version') ?? 1),
            ['merged_into' => $intoId],
            ['merged_into'],
            $meta
        );
    }

    public function storeIdForModel(Model $model): ?int
    {
        $storeId = $model->getAttribute('store_id');
        if ($storeId !== null && $storeId !== '') {
            return (int) $storeId;
        }

        if ($model instanceof \App\Models\PriceListItem) {
            $parent = DB::table('price_lists')->where('id', $model->price_list_id)->value('store_id');

            return $parent === null ? null : (int) $parent;
        }

        return null;
    }

    public function append(
        int $storeId,
        string $entityType,
        string $entityId,
        string $op,
        ?int $version = null,
        ?array $payload = null,
        ?array $changedFields = null,
        array $meta = []
    ): ChangeLog {
        return DB::transaction(function () use ($storeId, $entityType, $entityId, $op, $version, $payload, $changedFields, $meta) {
            $now = now();

            // The store's sequence row is created on first use and then incremented
            // under its own row lock, so two writers can never read the same seq.
            DB::table('store_sync_states')->insertOrIgnore([
                'store_id' => $storeId,
                'last_seq' => 0,
                'epoch' => 1,
                'compacted_through_seq' => 0,
                'created_at' => $now,
                'updated_at' => $now,
            ]);
            DB::table('store_sync_states')->where('store_id', $storeId)->increment('last_seq');
            $state = DB::table('store_sync_states')->where('store_id', $storeId)->first();

            $user = auth()->user();

            return ChangeLog::create([
                'store_id' => $storeId,
                'seq' => (int) $state->last_seq,
                'entity_type' => $entityType,
                'entity_id' => $entityId,
                'op' => $op,
                'version' => $version,
                'changed_fields' => $changedFields,
                'payload' => $payload,
                'occurred_at' => $now,
                'actor_type' => $meta['actor_type'] ?? ($user ? 'admin' : 'system'),
                'actor_id' => $meta['actor_id'] ?? ($user ? (string) $user->id : null),
                'sync_epoch' => (int) $state->epoch,
                'created_at' => $now,
            ]);
        });
    }
}