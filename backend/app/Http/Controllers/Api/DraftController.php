<?php

namespace App\Http\Controllers\Api;

use App\Models\DocumentDraft;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * ONL-003 / R8 — the cart, held by the server under a temporary id.
 *
 * A draft is what the cashier is still building: it carries no document number,
 * never appears in a report, and is thrown away or replaced without ceremony.
 * The version is what keeps two autosaves from overwriting each other: a save
 * written against an older version is refused and handed the newer draft.
 */
class DraftController
{
    private const KEEP_DAYS = 7;

    public function index(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);

        $drafts = DocumentDraft::where('store_id', $storeId)
            ->where('status', DocumentDraft::OPEN)
            ->where(fn ($q) => $q->whereNull('expires_at')->orWhere('expires_at', '>', now()))
            ->when(RequestTenant::counterId($request), fn ($q, $counterId) => $q->where('counter_id', $counterId))
            ->orderByDesc('updated_at')
            ->limit(50)
            ->get();

        return response()->json([
            'success' => true,
            'drafts' => $drafts->map(fn (DocumentDraft $draft) => $this->present($draft))->values(),
        ]);
    }

    public function show(Request $request, string $id): JsonResponse
    {
        $draft = $this->find($request, $id);

        if (!$draft || $draft->status !== DocumentDraft::OPEN) {
            return $this->missing();
        }

        if ($draft->isExpired()) {
            return response()->json([
                'success' => false,
                'code' => 'DRAFT_EXPIRED',
                'message' => 'This draft is too old to recall. Start a new bill.',
            ], 410);
        }

        return response()->json(['success' => true, 'draft' => $this->present($draft)]);
    }

    public function update(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);

        if (!preg_match('/^[A-Za-z0-9._:-]{1,64}$/', $id)) {
            return response()->json([
                'success' => false,
                'code' => 'DRAFT_ID_INVALID',
                'message' => 'A draft id is at most 64 letters, digits, dots, dashes or colons.',
            ], 422);
        }

        $validated = $request->validate([
            'kind' => 'nullable|string|max:32',
            'cart_payload' => 'required',
            'items_count' => 'nullable|integer|min:0',
            'grand_total' => 'nullable|numeric',
            'customer_name' => 'nullable|string|max:150',
            'salesperson_name' => 'nullable|string|max:150',
            'version' => 'nullable|integer|min:1',
        ]);

        $payload = is_string($validated['cart_payload'])
            ? json_decode($validated['cart_payload'], true)
            : $validated['cart_payload'];

        if (!is_array($payload)) {
            return response()->json([
                'success' => false,
                'code' => 'DRAFT_PAYLOAD_INVALID',
                'message' => 'The cart payload must be an object.',
            ], 422);
        }

        $draft = DocumentDraft::where('store_id', $storeId)->find($id);
        $offered = $validated['version'] ?? null;

        if ($draft && $offered !== null && (int) $offered !== (int) $draft->version) {
            return response()->json([
                'success' => false,
                'code' => 'DRAFT_VERSION_STALE',
                'message' => 'This draft moved on another screen. The newer copy is returned with this answer.',
                'draft' => $this->present($draft),
            ], 409);
        }

        $fields = [
            'kind' => $validated['kind'] ?? $draft?->kind ?? 'sales_invoice',
            'payload' => $payload,
            'items_count' => (int) ($validated['items_count'] ?? $draft?->items_count ?? 0),
            'grand_total' => (float) ($validated['grand_total'] ?? $draft?->grand_total ?? 0),
            'customer_name' => $validated['customer_name'] ?? $draft?->customer_name,
            'salesperson_name' => $validated['salesperson_name'] ?? $draft?->salesperson_name,
            'status' => DocumentDraft::OPEN,
            'expires_at' => now()->addDays(self::KEEP_DAYS),
        ];

        if ($draft) {
            $draft->fill($fields + ['version' => (int) $draft->version + 1])->save();

            return response()->json(['success' => true, 'draft' => $this->present($draft->fresh())]);
        }

        $created = DocumentDraft::create($fields + [
            'id' => $id,
            'store_id' => $storeId,
            'counter_id' => RequestTenant::counterId($request),
            'version' => 1,
        ]);

        return response()->json(['success' => true, 'draft' => $this->present($created)], 201);
    }

    public function destroy(Request $request, string $id): JsonResponse
    {
        $draft = $this->find($request, $id);

        if ($draft) {
            $draft->fill([
                'status' => DocumentDraft::DISCARDED,
                'version' => (int) $draft->version + 1,
            ])->save();
        }

        return response()->json(['success' => true, 'message' => 'Draft discarded.']);
    }

    private function find(Request $request, string $id): ?DocumentDraft
    {
        return DocumentDraft::where('store_id', RequestTenant::requireStoreId($request))->find($id);
    }

    /**
     * The client speaks of a cart; the row stores a payload. One shape goes out
     * so the till never depends on the column name.
     *
     * @return array<string,mixed>
     */
    private function present(DocumentDraft $draft): array
    {
        return [
            'id' => $draft->id,
            'kind' => $draft->kind,
            'cart_payload' => $draft->payload,
            'items_count' => (int) $draft->items_count,
            'grand_total' => (float) $draft->grand_total,
            'customer_name' => $draft->customer_name,
            'salesperson_name' => $draft->salesperson_name,
            'version' => (int) $draft->version,
            'status' => $draft->status,
            'expires_at' => $draft->expires_at?->toIso8601String(),
            'updated_at' => $draft->updated_at?->toIso8601String(),
        ];
    }

    private function missing(): JsonResponse
    {
        return response()->json(['success' => false, 'error' => 'draft_not_found'], 404);
    }
}
