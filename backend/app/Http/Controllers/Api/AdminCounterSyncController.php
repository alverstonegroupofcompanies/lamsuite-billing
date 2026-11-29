<?php

namespace App\Http\Controllers\Api;

use App\Models\AuditLog;
use App\Models\Counter;
use App\Models\CounterSyncCommand;
use App\Services\Sync\SyncEntityRegistry;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * SYN-002 / T6.7 — an owner asks one counter to re-fetch one entity type, or to
 * throw away its cache and start over. The command waits for the counter's next
 * heartbeat; the counter answers with start/finish acks on later beats.
 */
class AdminCounterSyncController
{
    public function requestResync(Request $request, int $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $counter = Counter::where('store_id', $storeId)->findOrFail($id);

        $validated = $request->validate([
            'type' => 'nullable|string|max:40',
            'all' => 'nullable|boolean',
            'confirm' => 'nullable|boolean',
        ]);

        $all = (bool) ($validated['all'] ?? false);
        $type = trim((string) ($validated['type'] ?? ''));

        if ($all) {
            if (!($validated['confirm'] ?? false)) {
                return response()->json([
                    'message' => 'A full reload throws away this counter\'s cache. Confirm to proceed.',
                    'errors' => ['confirm' => ['Confirm the full reload.']],
                ], 422);
            }
            $type = null;
        } else {
            if ($type === '') {
                return response()->json([
                    'message' => 'Name the entity type to re-fetch, or ask for everything with all=true.',
                    'errors' => ['type' => ['A type is required for a targeted resync.']],
                ], 422);
            }
            if (SyncEntityRegistry::modelClass($type) === null) {
                return response()->json([
                    'message' => "The change feed does not carry '{$type}'.",
                    'errors' => ['type' => ["Unknown entity type '{$type}'."]],
                ], 422);
            }
        }

        $command = CounterSyncCommand::create([
            'store_id' => $storeId,
            'counter_id' => $counter->id,
            'entity_type' => $type,
            'status' => 'pending',
            'requested_by' => $request->user()?->id,
            'requested_at' => now(),
        ]);

        AuditLog::log(
            'sync.resync_requested',
            'Counter',
            (string) $counter->id,
            null,
            ['type' => $type, 'full' => $all, 'command_id' => $command->id],
            $storeId
        );

        return response()->json([
            'success' => true,
            'command' => [
                'id' => $command->id,
                'counter_id' => $command->counter_id,
                'type' => $command->entity_type,
                'status' => $command->status,
                'requested_at' => $command->requested_at?->toIso8601String(),
            ],
        ], 201);
    }
}