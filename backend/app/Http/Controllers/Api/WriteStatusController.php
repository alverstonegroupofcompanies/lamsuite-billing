<?php

namespace App\Http\Controllers\Api;

use App\Models\SyncIdempotencyKey;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * ONL-004: after a timeout the till must find out what happened before it
 * retries. The answer is exactly one of saved, not saved or in progress, and it
 * is scoped to the calling store.
 */
class WriteStatusController
{
    
    public function show(Request $request, string $key): JsonResponse
    {
        $storeId = (int) $request->attributes->get('device_store_id');

        $row = SyncIdempotencyKey::where('store_id', $storeId)
            ->where('idempotency_key', $key)
            ->first();

        if ($row === null) {
            return response()->json([
                'status' => 'not_saved',
                'reason' => 'unknown_key',
                'message' => 'No request with this key has been filed.',
            ]);
        }

        if ($row->status === 'processing') {
            $stale = $row->processing_started_at === null
                || $row->processing_started_at->lt(now()->subMinutes((int) config("numbering.write_stall_minutes", 2)));

            if (!$stale) {
                return response()->json([
                    'status' => 'in_progress',
                    'started_at' => $row->processing_started_at?->toIso8601String(),
                ]);
            }

            // The worker that started this key is gone. The document is the truth:
            // if it exists the write landed, otherwise the attempt did not save.
            if ($this->documentExists($row)) {
                $row->forceFill(['status' => 'completed', 'outcome' => 'saved', 'processing_started_at' => null])->save();

                return $this->saved($row);
            }

            $row->forceFill(['status' => 'failed', 'outcome' => 'not_saved', 'processing_started_at' => null])->save();

            return response()->json([
                'status' => 'not_saved',
                'reason' => 'attempt_interrupted',
                'message' => 'The previous attempt stopped before it saved anything. It is safe to retry.',
            ]);
        }

        if ($row->status === 'completed' && $row->outcome !== 'not_saved') {
            return $this->saved($row);
        }

        return response()->json([
            'status' => 'not_saved',
            'reason' => 'previous_attempt_failed',
            'message' => $row->response['message'] ?? 'The previous attempt did not save a document. It is safe to retry.',
        ]);
    }

    private function saved(SyncIdempotencyKey $row): JsonResponse
    {
        return response()->json([
            'status' => 'saved',
            'document' => [
                'kind' => $row->entity_type,
                'table' => $row->document_table,
                'id' => $row->document_id,
                'number' => $row->document_number,
            ],
        ]);
    }

    private function documentExists(SyncIdempotencyKey $row): bool
    {
        $table = (string) $row->document_table;

        if ($table === '' || $table === 'pending' || !preg_match('/^[a-z_]+$/', $table) || !$row->document_id) {
            return false;
        }

        return DB::table($table)->where('id', $row->document_id)->exists();
    }
}
