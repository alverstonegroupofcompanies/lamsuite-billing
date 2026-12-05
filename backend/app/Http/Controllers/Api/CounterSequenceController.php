<?php

namespace App\Http\Controllers\Api;

use App\Models\Counter;
use App\Services\CounterSequenceService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * CNT-014 — the series a workstation used to number its own documents from.
 *
 * The device token names the counter; no parameter in the request can choose a
 * different one. The series is frozen (ONL-001): the manifest is the same object
 * the claim and the boot context answer with, and it is a read — a till can no
 * longer lease a block and number itself ahead of the store's book.
 */
class CounterSequenceController
{
    public function __construct(private readonly CounterSequenceService $sequences)
    {
    }

    public function index(Request $request): JsonResponse
    {
        $counter = $this->counter($request);

        if (!$counter) {
            return $this->unclaimed();
        }

        $manifest = $this->sequences->manifest($counter);

        return response()->json(['success' => true] + $manifest);
    }

    private function counter(Request $request): ?Counter
    {
        $id = $request->attributes->get('device_counter_id');

        return $id ? Counter::find($id) : null;
    }

    private function unclaimed(): JsonResponse
    {
        return response()->json([
            'success' => false,
            'error' => 'counter_unclaimed',
            'message' => 'This workstation is not on a counter yet. Ask the store owner for a counter activation code.',
        ], 409);
    }
}
