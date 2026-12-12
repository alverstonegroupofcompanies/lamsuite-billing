<?php

namespace App\Http\Controllers\Api;

use App\Models\InterStoreDocument;
use App\Models\StoreTradingLink;
use App\Services\Trading\StoreTradingLinkService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * IST-001/002: the owner's trading pairs. Links are organization-level, so a
 * write needs a specific store scope (the all-stores scope is read-only) and
 * access to both legs; a read needs either leg.
 */
class AdminTradingController
{
    use \App\Http\Controllers\Concerns\ScopesTradingAccess;

    public function __construct(private StoreTradingLinkService $links)
    {
    }

    public function index(Request $request): JsonResponse
    {
        $query = StoreTradingLink::with(['sellerStore', 'buyerStore', 'sellerParty', 'buyerParty'])
            ->withCount(['documents as pending_documents_count' => fn ($q) => $q->whereIn('status', InterStoreDocument::PENDING_STATUSES)]);

        if (!$request->attributes->get('store_scope_all')) {
            $storeIds = $this->readableStoreIds($request);
            $query->where(fn ($q) => $q->whereIn('seller_store_id', $storeIds)->orWhereIn('buyer_store_id', $storeIds));
        }

        if ($request->query('status')) {
            $query->where('status', $request->query('status'));
        }

        return response()->json(['links' => $query->orderBy('id')->get()]);
    }

    public function store(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'seller_store_id' => 'required|integer',
            'buyer_store_id' => 'required|integer',
            'enabled' => 'nullable|boolean',
            'auto_accept' => 'nullable|boolean',
            'buyer_rate_rule' => 'nullable|string',
            'mismatch_tolerance_paise' => 'nullable|integer|min:0',
            'notify_on_send' => 'nullable|boolean',
            'notify_on_post' => 'nullable|boolean',
            'notify_on_return' => 'nullable|boolean',
        ]);

        $this->assertBothStoresReachable($request, (int) $validated['seller_store_id'], (int) $validated['buyer_store_id']);

        $link = $this->links->link(
            (int) $validated['seller_store_id'],
            (int) $validated['buyer_store_id'],
            $validated,
            $request->user()
        );

        return response()->json(['success' => true, 'link' => $link], 201);
    }

    public function show(Request $request, int $id): JsonResponse
    {
        $link = $this->findReadableLink($request, $id);

        return response()->json([
            'link' => $link->load(['sellerStore', 'buyerStore', 'sellerParty', 'buyerParty']),
            'pending_documents_count' => $link->documents()->whereIn('status', InterStoreDocument::PENDING_STATUSES)->count(),
        ]);
    }

    public function update(Request $request, int $id): JsonResponse
    {
        $link = StoreTradingLink::findOrFail($id);
        $this->assertBothStoresReachable($request, (int) $link->seller_store_id, (int) $link->buyer_store_id);

        $validated = $request->validate([
            'enabled' => 'nullable|boolean',
            'auto_accept' => 'nullable|boolean',
            'buyer_rate_rule' => 'nullable|string',
            'mismatch_tolerance_paise' => 'nullable|integer|min:0',
            'notify_on_send' => 'nullable|boolean',
            'notify_on_post' => 'nullable|boolean',
            'notify_on_return' => 'nullable|boolean',
        ]);

        $link = $this->links->update($link, $validated, $request->user());

        return response()->json(['success' => true, 'link' => $link]);
    }

    public function destroy(Request $request, int $id): JsonResponse
    {
        $link = StoreTradingLink::findOrFail($id);
        $this->assertBothStoresReachable($request, (int) $link->seller_store_id, (int) $link->buyer_store_id);

        $this->links->unlink($link, $request->user());

        return response()->json(['success' => true]);
    }
}