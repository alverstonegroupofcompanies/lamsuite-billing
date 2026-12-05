<?php

namespace App\Http\Controllers\Api;

use App\Models\Counter;
use App\Models\HeldBill;
use App\Models\SyncEvent;
use App\Models\Store;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class HeldBillController
{
    private function resolveStoreId(Request $request): int
    {
        // G1-SEC: the authenticated counter's store, or the person's checked scope.
        return \App\Support\RequestTenant::requireStoreId($request);
    }

    /** The counter this request speaks for, when a device token made it. */
    private function deviceCounter(Request $request): ?Counter
    {
        $counterId = \App\Support\RequestTenant::counterId($request);

        return $counterId === null ? null : Counter::find($counterId);
    }

    public function index(Request $request): JsonResponse
    {
        $storeId = $this->resolveStoreId($request);
        $heldBills = HeldBill::where('store_id', $storeId)
            ->where('status', 'held')
            ->orderBy('held_at', 'desc')
            ->get();

        return response()->json([
            'success' => true,
            'held_bills' => $heldBills,
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $storeId = $this->resolveStoreId($request);
        $validated = $request->validate([
            'id' => 'nullable|string',
            'held_by_counter_id' => 'nullable|string',
            'held_by_counter_name' => 'nullable|string',
            'held_by_user_name' => 'nullable|string',
            'customer_name' => 'nullable|string',
            'items_count' => 'required|integer',
            'grand_total' => 'required|numeric',
            'cart_payload' => 'required',
            'recall_scope' => 'nullable|string|in:store,counter',
        ]);

        // The counter that holds a bill is the one the server authenticated, not
        // the one a body field names.
        $holder = $this->deviceCounter($request);

        $id = $validated['id'] ?? ('hold_' . (int)(microtime(true) * 1000) . '_' . bin2hex(random_bytes(3)));
        $cartPayload = is_string($validated['cart_payload']) 
            ? json_decode($validated['cart_payload'], true) 
            : $validated['cart_payload'];

        $heldBill = HeldBill::where('store_id', $storeId)->find($id) ?: new HeldBill(['id' => $id, 'store_id' => $storeId]);
        $heldBill->fill([
                'held_by_counter_id' => $holder?->counter_code ?? ($validated['held_by_counter_id'] ?? 'C01'),
                'held_by_counter_name' => $holder?->counter_name ?? ($validated['held_by_counter_name'] ?? 'Main Counter'),
                'held_by_user_name' => $validated['held_by_user_name'] ?? 'Cashier',
                'customer_name' => $validated['customer_name'] ?? 'Walk-in Customer',
                'items_count' => $validated['items_count'],
                'grand_total' => $validated['grand_total'],
                'held_at' => (int)(microtime(true) * 1000),
                'cart_payload' => $cartPayload,
                'status' => 'held',
                'recall_scope' => $validated['recall_scope'] ?? 'store',
            ]
        );
        $heldBill->save();

        // Broadcast to SSE stream for all counters
        SyncEvent::create([
            'store_id' => $storeId,
            'entity_type' => 'held_bill',
            'entity_id' => $heldBill->id,
            'action' => 'create',
            'client_data' => $heldBill->toArray(),
            'status' => 'resolved',
        ]);

        return response()->json([
            'success' => true,
            'held_bill' => $heldBill,
            'message' => 'Bill placed on hold and synced across counters.',
        ], 201);
    }

    public function claim(Request $request, string $id): JsonResponse
    {
        $storeId = $this->resolveStoreId($request);
        $claimant = $this->deviceCounter($request)?->counter_code ?? $request->input('counter_id', 'C01');

        $heldBill = HeldBill::where('store_id', $storeId)->findOrFail($id);

        if ($heldBill->recall_scope === 'counter' && $heldBill->held_by_counter_id !== $claimant) {
            return response()->json([
                'success' => false,
                'code' => 'HELD_BILL_SCOPE',
                'message' => 'This bill was held privately at counter ' . $heldBill->held_by_counter_id . '.',
            ], 403);
        }

        // One statement decides the winner: whoever still sees `held` claims it;
        // a counter that raced in after the claim affects no row and is refused.
        $claimed = HeldBill::where('store_id', $storeId)
            ->where('id', $id)
            ->where('status', 'held')
            ->update([
                'status' => 'claimed',
                'claimed_by_counter_id' => $claimant,
                'claimed_at' => (int)(microtime(true) * 1000),
                'updated_at' => now(),
            ]);

        if ($claimed === 0) {
            $heldBill->refresh();

            return response()->json([
                'success' => false,
                'message' => "This bill has already been {$heldBill->status} by counter {$heldBill->claimed_by_counter_id}.",
            ], 409);
        }

        $heldBill->refresh();

        // Broadcast claim event
        SyncEvent::create([
            'store_id' => $storeId,
            'entity_type' => 'held_bill',
            'entity_id' => $heldBill->id,
            'action' => 'claim',
            'client_data' => ['id' => $heldBill->id, 'claimed_by_counter_id' => $claimant],
            'status' => 'resolved',
        ]);

        return response()->json([
            'success' => true,
            'held_bill' => $heldBill,
            'message' => 'Held bill claimed successfully.',
        ]);
    }

    public function destroy(Request $request, string $id): JsonResponse
    {
        $storeId = $this->resolveStoreId($request);
        $heldBill = HeldBill::where('store_id', $storeId)->find($id);

        if ($heldBill) {
            $heldBill->update(['status' => 'cancelled']);

            SyncEvent::create([
                'store_id' => $storeId,
                'entity_type' => 'held_bill',
                'entity_id' => $id,
                'action' => 'delete',
                'client_data' => ['id' => $id],
                'status' => 'resolved',
            ]);
        }

        return response()->json([
            'success' => true,
            'message' => 'Held bill removed.',
        ]);
    }
}
