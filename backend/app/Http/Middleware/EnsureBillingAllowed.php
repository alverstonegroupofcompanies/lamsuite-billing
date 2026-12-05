<?php

namespace App\Http\Middleware;

use App\Models\Counter;
use App\Models\Store;
use App\Services\Sync\SyncVersionGate;
use App\Support\RequestTenant;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * ONL-007 / R7 — a billing door refuses before anything is filed, and it says
 * exactly why: the store is suspended, this counter was revoked or locked, or
 * the build is below the owner's floor.
 *
 * It sits on write doors only. Reads of existing documents stay open, so a till
 * on a blocked store can still show the owner what happened before the block
 * and tell the cashier what to do about it.
 */
class EnsureBillingAllowed
{
    public function handle(Request $request, Closure $next): Response
    {
        $store = Store::find(RequestTenant::storeId($request));

        if ($store && !$store->is_active) {
            return $this->refuse('STORE_DISABLED', 'This store is suspended by administration. Billing resumes when it is re-enabled.', 403);
        }

        $counterId = RequestTenant::counterId($request);
        $counter = $counterId ? Counter::find($counterId) : null;

        if ($counter?->status === Counter::STATUS_REVOKED) {
            return $this->refuse('COUNTER_REVOKED', 'This counter has been retired by the store owner. Ask for a new activation code.', 403);
        }

        if ($counter?->status === Counter::STATUS_LOCKED) {
            return $this->refuse('COUNTER_LOCKED', 'This counter has been locked by the store owner. Ask to have it unlocked.', 403);
        }

        $reported = trim((string) $request->header('X-App-Version', ''));

        if ($reported !== '') {
            $gate = app(SyncVersionGate::class);

            if (!$gate->supports($reported, $store?->id)) {
                return response()->json([
                    'success' => false,
                    'error' => 'APP_VERSION_TOO_OLD',
                    'min_version' => $gate->minVersion($store?->id),
                    'message' => "This desktop build ({$reported}) is older than the minimum this store requires. Update the app to keep billing.",
                ], 426);
            }
        }

        return $next($request);
    }

    private function refuse(string $code, string $message, int $status): Response
    {
        return response()->json([
            'success' => false,
            'error' => $code,
            'message' => $message,
        ], $status);
    }
}
