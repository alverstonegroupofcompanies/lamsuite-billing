<?php

namespace App\Http\Controllers\Api;

use App\Models\AuditLog;
use App\Models\Counter;
use App\Services\DocumentNumbering\SeriesEditor;
use App\Services\DocumentNumbering\SeriesView;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * DOC-012 / T1.9 — the store's number series as the till shows them.
 *
 * Every counter of a store sees the same series: the counter never owns or
 * moves a number (DOC-001). Display only; the number a document gets is
 * assigned when the server commits it.
 */
class NumberingSeriesController
{
    public function __construct(private readonly SeriesView $series)
    {
    }

    public function index(Request $request): JsonResponse
    {
        $counterId = $request->attributes->get('device_counter_id');
        $counter = $counterId ? Counter::find($counterId) : null;

        $adminStoreId = $request->attributes->get('admin_web_session')
            ? (int) $request->attributes->get('device_store_id')
            : null;

        if (!$counter && !$adminStoreId) {
            return response()->json([
                'success' => false,
                'error' => 'counter_unclaimed',
                'message' => 'This workstation is not on a counter yet. Ask the store owner for a counter activation code.',
            ], 409);
        }

        return response()->json(['success' => true] + $this->series->forStore($adminStoreId ?? (int) $counter->store_id));
    }

    /**
     * The till's Document Sequences screen, saved on purpose. A counter's routine
     * settings save never carries numbering (SET-03); this is the one door that
     * does, and it moves the store's series every counter numbers from.
     */
    public function update(Request $request, SeriesEditor $editor): JsonResponse
    {
        $counterId = $request->attributes->get('device_counter_id');
        $counter = $counterId ? Counter::find($counterId) : null;

        $adminStoreId = $request->attributes->get('admin_web_session')
            ? (int) $request->attributes->get('device_store_id')
            : null;

        if (!$counter && !$adminStoreId) {
            return response()->json([
                'success' => false,
                'error' => 'counter_unclaimed',
                'message' => 'This workstation is not on a counter yet. Ask the store owner for a counter activation code.',
            ], 409);
        }

        $sequences = $request->input('sequences');
        if (!is_array($sequences)) {
            return response()->json([
                'success' => false,
                'error' => 'sequences_required',
                'message' => 'Send the Document Sequences settings to save.',
            ], 422);
        }

        $storeId = $adminStoreId ?? (int) $counter->store_id;
        $changed = $editor->apply($storeId, $sequences, null, $counter ? 'counter ' . ($counter->counter_code ?? $counter->id) : 'admin web access');

        if ($changed !== []) {
            AuditLog::log(
                'update_document_sequences',
                'DocumentSequence',
                // The store whose numbering moved. The series go in new_values:
                // joined, they overflow entity_id's 50 characters.
                (string) $storeId,
                null,
                ['doc_types' => $changed, 'counter_id' => $counter->id],
                $storeId
            );
        }

        return response()->json([
            'success' => true,
            'changed' => $changed,
            'sequences' => $editor->forTill($storeId),
        ] + $this->series->forStore($storeId));
    }
}
