<?php

namespace App\Http\Controllers\Concerns;

use App\Models\Store;
use App\Models\StoreTradingLink;
use Illuminate\Http\Request;

/**
 * IST-016: one answer to "may this admin see/change this trading pair?" —
 * a read needs either leg, a write needs both.
 */
trait ScopesTradingAccess
{
    /** @return list<int> */
    private function readableStoreIds(Request $request): array
    {
        $user = $request->user();
        if ($user->role === 'super_admin') {
            return Store::pluck('id')->all();
        }

        $active = (int) ($request->attributes->get('active_store_id') ?? $user->store_id);
        $ids = [$active];
        $extra = $user->accessibleStoreIds();
        if (is_array($extra)) {
            $ids = array_merge($ids, $extra);
        }

        return array_values(array_unique(array_filter($ids)));
    }

    private function findReadableLink(Request $request, int $id): StoreTradingLink
    {
        $link = StoreTradingLink::findOrFail($id);
        $storeIds = $this->readableStoreIds($request);
        if (count(array_intersect($link->storeIds(), $storeIds)) === 0) {
            abort(404, 'This trading link is not visible to your store.');
        }

        return $link;
    }

    private function assertBothStoresReachable(Request $request, int $sellerStoreId, int $buyerStoreId): void
    {
        $user = $request->user();
        foreach ([$sellerStoreId, $buyerStoreId] as $storeId) {
            if (!$user->canAccessStore($storeId)) {
                abort(403, 'You need access to both stores of a trading pair to change it.');
            }
        }
    }
}