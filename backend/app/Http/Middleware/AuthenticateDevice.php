<?php

namespace App\Http\Middleware;

use App\Models\Counter;
use App\Models\Device;
use App\Models\Store;
use App\Services\Auth\CounterTokenValidator;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Authenticates a paired POS workstation by its device token and pins all
 * tenant-scoped work to the store that token was issued for.
 */
class AuthenticateDevice
{
    public function handle(Request $request, Closure $next): Response
    {
        $rawToken = $request->header('X-Device-Token') ?: $request->input('device_token', '');
        $validation = app(CounterTokenValidator::class)->validate(is_string($rawToken) ? $rawToken : '');

        if (!$validation['ok']) {
            return $this->deny($validation['message'], $validation['status'], $validation['code']);
        }

        $adminSession = $validation['admin_session'] ?? null;

        // A drawer, a counter PIN and an offline queue all belong to a counter,
        // and an admin sign-in is not one.
        if ($adminSession && $this->needsCounter($request)) {
            return $this->deny(
                'This needs a counter. Admin access has no cash drawer, counter PIN or offline queue.',
                403,
                'counter_required'
            );
        }

        $device = $validation['device'];
        $counter = $validation['counter'];
        $status = $device?->status ?? $counter?->status;
        $store = $validation['store'];

        // CNT-011: the counter is the tenant principal, so an administrator who
        // locks or retires it stops its workstation — even when the device row
        // still reads "active".
        $counter = $counter ?? ($device?->counter_id ? Counter::find($device->counter_id) : null);

        if (!$store) {
            return $this->deny('Store license is suspended or deactivated.', 403);
        }

        // The workstation's own credential is dead once it is revoked or locked:
        // that is an authentication failure, not a billing decision.
        if ($device && in_array($status, ['revoked', 'locked'], true)) {
            $code = $status === 'revoked' ? CounterTokenValidator::CODE_REVOKED : 'counter_locked';
            return $this->deny('This workstation has been revoked or locked by the store administrator.', 403, $code);
        }

        if ($status === 'pending_approval') {
            return $this->deny('This workstation is pending approval from the store owner.', 403);
        }

        // ONL-007: a suspended store or a retired counter still reads. The state
        // is carried on the request so write doors can name the reason exactly
        // (EnsureBillingAllowed) instead of every read failing with an auth error.
        if (!$store->is_active) {
            $request->attributes->set('billing_block', 'STORE_DISABLED');
        } elseif ($counter && in_array($counter->status, [Counter::STATUS_REVOKED, Counter::STATUS_LOCKED], true)) {
            $request->attributes->set(
                'billing_block',
                $counter->status === Counter::STATUS_REVOKED ? 'COUNTER_REVOKED' : 'COUNTER_LOCKED'
            );
        }

        $storeId = (int) $store->id;
        $requested = $request->header('X-Store-Id')
            ?? $request->input('store_id')
            ?? $request->query('store_id');

        if ($requested !== null && $requested !== '' && !$this->requestedStoreMatches($requested, $storeId)) {
            // Older POS builds submit a local registry key ("store_main") that
            // is not a server store. The device token is still the tenant
            // authority, so ignore the key instead of rejecting every request.
            if (!$this->isLocalRegistryKey($requested)) {
                return $this->deny('Tenant isolation violation: this device is not registered for the requested store.', 403);
            }
        }

        $request->attributes->set('device_id', $device?->id);
        $request->attributes->set('device_uuid', $device?->device_uuid ?? $counter?->device_uuid);
        $request->attributes->set('device_store_id', $storeId);
        // CNT-001: the counter, not the workstation, is the tenant principal.
        $request->attributes->set('device_counter_id', $counter?->id ?? $device?->counter_id);
        $request->merge(['store_id' => $storeId]);

        if ($adminSession) {
            $request->attributes->set('admin_web_session', $adminSession->id);
            $request->attributes->set('device_uuid', $adminSession->device_uuid);
        }

        return $next($request);
    }

    private function needsCounter(Request $request): bool
    {
        if ($request->is('api/counter/shift', 'api/counter/shift/*', 'api/counter/unlock', 'api/sync/push', 'api/sync/push/*')) {
            return true;
        }

        return $request->isMethod('POST') && $request->is('api/expenses');
    }

    private function requestedStoreMatches(mixed $requested, int $storeId): bool
    {
        if (is_numeric($requested)) {
            return (int) $requested === $storeId;
        }

        return Store::where('id', $storeId)->where('code', $requested)->exists();
    }

    private function isLocalRegistryKey(mixed $requested): bool
    {
        return is_string($requested) && preg_match('/^store_/i', trim($requested)) === 1;
    }

    private function deny(string $message, int $status, string $code = CounterTokenValidator::CODE_UNAUTHENTICATED): Response
    {
        return response()->json([
            'success' => false,
            'error' => 'DEVICE_AUTH_FAILED',
            'code' => $code,
            'message' => $message,
        ], $status);
    }
}
