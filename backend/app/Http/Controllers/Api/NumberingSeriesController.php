<?php

namespace App\Http\Controllers\Api;

use App\Models\Counter;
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

        if (!$counter) {
            return response()->json([
                'success' => false,
                'error' => 'counter_unclaimed',
                'message' => 'This workstation is not on a counter yet. Ask the store owner for a counter activation code.',
            ], 409);
        }

        return response()->json(['success' => true] + $this->series->forStore((int) $counter->store_id));
    }
}
