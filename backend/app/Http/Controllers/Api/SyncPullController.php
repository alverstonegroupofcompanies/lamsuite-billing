<?php

namespace App\Http\Controllers\Api;

use App\Models\ChangeLog;
use App\Models\StoreSyncState;
use App\Services\Sync\SyncEntityRegistry;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;

/**
 * SYNC-102/110, v2: cursor pull and checksums. v1 stays beside these until two
 * releases have shown the tills on v2 (D4).
 */
class SyncPullController
{
    public const SYNC_SCHEMA_VERSION = 1;

    private const DEFAULT_LIMIT = 500;
    private const MAX_LIMIT = 500;
    private const MAX_PAGE_BYTES = 2 * 1024 * 1024;

    public function pull(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);

        $limit = (int) $request->query('limit', self::DEFAULT_LIMIT);
        $limit = max(1, min(self::MAX_LIMIT, $limit));

        $requested = $request->query('types');
        $requested = is_array($requested)
            ? array_values(array_unique(array_filter(array_map('strval', $requested), fn ($t) => $t !== '')))
            : array_keys(SyncEntityRegistry::all());

        $cursors = $request->query('cursors');
        $cursors = is_array($cursors) ? $cursors : [];

        $state = StoreSyncState::find($storeId);
        $epoch = $state?->epoch ?? 1;
        $compactedThrough = $state?->compacted_through_seq ?? 0;
        $lastSeq = $state?->last_seq ?? 0;

        $clientEpoch = $request->query('epoch');
        $clientEpoch = ($clientEpoch === null || $clientEpoch === '') ? null : (int) $clientEpoch;
        $schemaVersion = $request->query('schema_version');
        $schemaVersion = ($schemaVersion === null || $schemaVersion === '') ? null : (int) $schemaVersion;

        $changes = [];
        $resyncRequired = [];
        $remaining = $limit;
        $bytes = 0;

        foreach ($requested as $type) {
            if (SyncEntityRegistry::modelClass($type) === null) {
                $resyncRequired[] = ['type' => $type, 'reason' => 'unknown_type'];
                continue;
            }

            if ($schemaVersion !== null && $schemaVersion !== self::SYNC_SCHEMA_VERSION) {
                $resyncRequired[] = ['type' => $type, 'reason' => 'schema_change'];
                continue;
            }

            $cursor = max(0, (int) ($cursors[$type] ?? 0));

            if (($clientEpoch !== null && $clientEpoch !== $epoch) || $cursor > $lastSeq) {
                // A cursor the server never issued belongs to another lineage;
                // an empty page would silently drop everything before it.
                $resyncRequired[] = ['type' => $type, 'reason' => 'epoch_mismatch'];
                continue;
            }

            if ($cursor < $compactedThrough) {
                $resyncRequired[] = ['type' => $type, 'reason' => 'cursor_below_compaction'];
                continue;
            }

            $take = $remaining > 0 ? $remaining + 1 : 1;
            $logs = ChangeLog::forStore($storeId)
                ->where('entity_type', $type)
                ->after($cursor)
                ->orderBy('seq')
                ->limit($take)
                ->get();

            $hasMore = false;
            if ($logs->count() > $remaining) {
                $hasMore = true;
                $logs = $logs->take($remaining);
            }

            $rows = [];
            $nextCursor = $cursor;
            foreach ($logs as $log) {
                $row = [
                    'id' => (string) $log->entity_id,
                    'op' => $log->op,
                    'version' => $log->version,
                    'changed_fields' => $log->changed_fields,
                    'payload' => $log->payload,
                ];
                $rowBytes = strlen(json_encode($row, JSON_UNESCAPED_SLASHES)) + 1;

                if ($bytes + $rowBytes > self::MAX_PAGE_BYTES) {
                    // Never split a page mid-row: stop before it and let the
                    // cursor stay on the last row actually delivered.
                    $hasMore = true;
                    break;
                }

                $bytes += $rowBytes;
                $rows[] = $row;
                $nextCursor = (int) $log->seq;
            }

            $remaining -= count($rows);

            $changes[$type] = [
                'rows' => $rows,
                'next_cursor' => $nextCursor,
                'has_more' => $hasMore,
            ];
        }

        return response()->json([
            'epoch' => $epoch,
            'changes' => $changes,
            'resync_required' => $resyncRequired,
            'server_time' => Carbon::now()->toISOString(),
        ]);
    }

    /**
     * A cheap "has anything changed?" door for the till's notice channel.
     * With `since_seq`/`epoch` it long-polls: it only answers when the store's
     * sequence moves (or the wait runs out), so an idle counter is one request.
     */
    public function notice(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $wait = max(0, min(25, (int) $request->query('wait', 0)));
        $sinceSeq = $request->query('since_seq');
        $sinceEpoch = $request->query('epoch');
        $deadline = microtime(true) + $wait;

        for (;;) {
            $state = StoreSyncState::find($storeId);
            $epoch = (int) ($state?->epoch ?? 1);
            $seq = (int) ($state?->last_seq ?? 0);

            $unchanged = $sinceSeq !== null
                && (int) $sinceSeq === $seq
                && ($sinceEpoch === null || (int) $sinceEpoch === $epoch);

            if (!$unchanged || microtime(true) >= $deadline) {
                break;
            }

            usleep(250_000);
        }

        return response()->json([
            'epoch' => $epoch,
            'seq' => $seq,
            'server_time' => Carbon::now()->toISOString(),
        ]);
    }

    public function checksums(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);

        $requested = $request->query('types');
        $types = is_array($requested)
            ? array_values(array_intersect(array_map('strval', $requested), array_keys(SyncEntityRegistry::all())))
            : array_keys(SyncEntityRegistry::all());

        $days = (int) $request->query('days', 30);

        return response()->json(
            app(\App\Services\Sync\SyncChecksumService::class)->forStore($storeId, $types, $days)
        );
    }
}