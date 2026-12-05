<?php

namespace App\Services\Sync;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * T7.4 — the work a store still owes before its numbering switches.
 *
 * Two things are outstanding: a till whose last heartbeat still reported unsent
 * items (the offline queue of a pre-phase-1 build), and a write the server started
 * but never answered (an idempotency row still in progress). Both can still become
 * a document after the switch, so a store with either one keeps its legacy
 * numbering until the operator resolves it.
 */
class OfflineFlushGate
{
    /**
     * @param  int|null  $storeId  null asks every store
     * @return list<array<string, mixed>>
     */
    public function unresolved(?int $storeId = null): array
    {
        return array_merge(
            $this->unsentTillWork($storeId),
            $this->writesWithoutVerdict($storeId),
        );
    }

    /** True when this store cannot switch yet. */
    public function blocks(int $storeId): bool
    {
        return $this->unresolved($storeId) !== [];
    }

    /** @return list<array<string, mixed>> */
    private function unsentTillWork(?int $storeId): array
    {
        if (!Schema::hasTable('device_sessions')) {
            return [];
        }

        $rows = DB::table('device_sessions as s')
            ->leftJoin('counters as c', 'c.id', '=', 's.counter_id')
            ->when($storeId !== null, fn ($q) => $q->where('s.store_id', $storeId))
            ->where(function ($q) {
                $q->where('s.sync_pending', '>', 0)->orWhere('s.unsynced_items_count', '>', 0);
            })
            ->orderBy('s.store_id')
            ->orderBy('s.counter_id')
            ->get([
                's.store_id',
                's.counter_id',
                's.counter_code',
                'c.counter_code as counter_name',
                's.app_version',
                's.sync_pending',
                's.unsynced_items_count',
                's.sync_reported_at',
                's.last_active_at',
            ]);

        return $rows->map(fn ($row) => [
            'store_id' => (int) $row->store_id,
            'kind' => 'till_queue',
            'counter_id' => $row->counter_id === null ? null : (int) $row->counter_id,
            'counter' => $row->counter_code ?: $row->counter_name,
            'app_version' => $row->app_version,
            'pending' => max((int) $row->sync_pending, (int) $row->unsynced_items_count),
            'reported_at' => $row->sync_reported_at ?: $row->last_active_at,
            'resolution' => 'flush the till, or carry the items in by hand',
        ])->all();
    }

    /** @return list<array<string, mixed>> */
    private function writesWithoutVerdict(?int $storeId): array
    {
        if (!Schema::hasTable('sync_idempotency_keys')) {
            return [];
        }

        $hasOutcome = Schema::hasColumn('sync_idempotency_keys', 'outcome');
        $columns = ['store_id', 'counter_id', 'idempotency_key', 'entity_type', 'entity_id', 'status', 'updated_at'];
        $columns = array_values(array_filter($columns, fn (string $column) => Schema::hasColumn('sync_idempotency_keys', $column)));

        $rows = DB::table('sync_idempotency_keys')
            ->when($storeId !== null, fn ($q) => $q->where('store_id', $storeId))
            ->where(function ($q) use ($hasOutcome) {
                $q->where('status', 'processing');

                if ($hasOutcome) {
                    $q->orWhere('outcome', 'in_progress');
                }
            })
            ->orderBy('store_id')
            ->get($columns);

        return $rows->map(fn ($row) => [
            'store_id' => (int) $row->store_id,
            'kind' => 'write_without_verdict',
            'counter_id' => property_exists($row, 'counter_id') && $row->counter_id !== null ? (int) $row->counter_id : null,
            'counter' => null,
            'app_version' => null,
            'pending' => 1,
            'reported_at' => $row->updated_at ?? null,
            'resolution' => sprintf(
                'settle write %s (%s) with GET /api/writes/%s',
                $row->idempotency_key,
                $row->entity_type ?: 'document',
                $row->idempotency_key,
            ),
        ])->all();
    }
}
