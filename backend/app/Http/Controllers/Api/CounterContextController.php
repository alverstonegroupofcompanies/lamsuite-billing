<?php

namespace App\Http\Controllers\Api;

use App\Models\AdminWebSession;
use App\Models\Counter;
use App\Models\Device;
use App\Services\DocumentNumbering\SeriesView;
use App\Support\Counter\CounterProfile;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * CNT-011 / PRF-001 — what a claimed counter is, what it may do, how long it
 * may work offline, and which credential caches it may fill.
 *
 * The device token names the counter. No parameter in the request can choose a
 * different one, and no answer carries a PIN, a hash or a token.
 */
class CounterContextController
{
    /**
     * T4.3: phase 1 is online-only, so no credential cache ships and no hash
     * leaves the server. The manifest says so plainly instead of letting the
     * till guess from a 404; phase 2 may light these up again.
     */
    private const CREDENTIAL_CACHES = [
        'counter_unlock',
        'approver_pins',
        'salesperson_pins',
        'pharmacist_pins',
        'drug_schedules',
    ];

    public function show(Request $request): JsonResponse
    {
        if ($request->attributes->get('admin_web_session')) {
            return $this->webAdminContext($request);
        }

        $counter = $this->resolveCounter($request);

        if (!$counter) {
            return response()->json([
                'success' => false,
                'error' => 'counter_unclaimed',
                'message' => 'This workstation is not on a counter yet. Ask the store owner for a counter activation code.',
            ], 409);
        }

        $store = $counter->store;

        // ONL-007: the boot document is where a till learns it cannot bill. A
        // suspended store or a retired counter is named with its own code here,
        // and the billing doors answer the same way (EnsureBillingAllowed).
        if ($store && !$store->is_active) {
            return $this->blocked('STORE_DISABLED', 'This store is suspended by administration.');
        }

        if (in_array($counter->status, [Counter::STATUS_REVOKED, Counter::STATUS_LOCKED], true)) {
            return $counter->status === Counter::STATUS_REVOKED
                ? $this->blocked('COUNTER_REVOKED', 'This counter has been retired by the store owner.')
                : $this->blocked('COUNTER_LOCKED', 'This counter has been locked by the store owner.');
        }

        $isPharmacy = $store && (($store->store_type ?? 'pharmacy') === 'pharmacy');
        $lockedUntil = $counter->unlock_locked_until;

        // PRF-001: a counter that has never been handed a document gets the
        // canonical one here, so the till boots from a complete profile whether
        // or not an owner has opened the screen yet.
        $permissions = CounterProfile::seed($counter);

        return response()->json([
            'success' => true,
            'counter' => [
                'id' => $counter->id,
                'counter_code' => $counter->counter_code,
                'counter_name' => $counter->counter_name,
                'location_name' => $counter->location_name,
                'is_remote' => (bool) $counter->is_remote,
                'is_digital_only' => (bool) $counter->is_digital_only,
                'printer_profile' => $counter->printer_profile,
                'receipt_customization' => $counter->receipt_customization,
                'status' => $counter->status,
                'is_locked' => $lockedUntil !== null && $lockedUntil->isFuture(),
            ],
            'store' => [
                'id' => $store?->id,
                'name' => $store?->name,
                'code' => $store?->code,
                'is_pharmacy' => $isPharmacy,
            ],
            'profile' => [
                'permissions' => $permissions,
                'version' => (int) ($counter->permission_profile_version ?? CounterProfile::VERSION),
                'updated_at' => $counter->updated_at?->toIso8601String(),
            ],
            'defaults' => [
                'timezone' => $store?->timezone,
                'tax_mode' => $store?->tax_mode,
                'gst_type' => $store?->gst_type,
                'invoice_prefix' => $store?->invoice_prefix,
                'license_plan' => $store?->license_plan,
                'license_expires_at' => $store?->license_expires_at,
            ],
            // DOC-001 / DOC-012: the store's series, for display. The counter owns none.
            'numbering' => app(SeriesView::class)->forStore((int) $counter->store_id),
            // ONL-012: the live notice channel this till listens to.
            'realtime' => [
                'host' => (string) config('desktop.realtime.host'),
                'port' => (int) config('desktop.realtime.port'),
                'scheme' => (string) config('desktop.realtime.scheme'),
                'key' => (string) config('broadcasting.connections.reverb.key'),
                'channel' => 'private-store.' . (int) $counter->store_id,
                'event' => 'notice',
                'auth_endpoint' => '/api/broadcasting/auth',
            ],
            // SYN-005 / T8.4: the till reads which sync protocol this store is
            // on from its own context; off is the rollback to the v1 pull.
            'capabilities' => [
                'sync_protocol_v2' => $store ? $store->featureFlag('sync_protocol_v2') : true,
            ],
            'locking' => [
                'idle_lock_minutes' => (int) ($counter->idle_lock_minutes ?? Counter::DEFAULT_IDLE_LOCK_MINUTES),
                'unlock' => [
                    // Whether a PIN exists is boot metadata; the hash stays server-side.
                    'pin_set' => $counter->unlock_pin_hash !== null,
                    'failed_attempts' => (int) $counter->unlock_failed_attempts,
                    'locked_until' => $lockedUntil?->toIso8601String(),
                ],
            ],
            'pharmacy' => $isPharmacy ? [
                'drug_license_numbers' => $store?->drug_license_numbers,
            ] : null,
            'credentials' => array_map(fn (string $kind) => [
                'kind' => $kind,
                'available' => false,
                'url' => null,
                'offline_verification' => 'not_shipped',
            ], self::CREDENTIAL_CACHES),
            'server_time' => now()->toIso8601String(),
        ]);
    }

    /**
     * PRF-004: the watermark alone, for a till that is only asking whether its
     * cached document is still the one in force. Cheap enough to ask often; it
     * answers with a number, never with the document, so a till cannot learn a
     * permission from this call — it has to read /api/counter/context for that.
     */
    public function version(Request $request): JsonResponse
    {
        if ($request->attributes->get('admin_web_session')) {
            return response()->json([
                'success' => true,
                'counter_id' => 0,
                'counter_code' => AdminWebSession::COUNTER_CODE,
                'permission_profile_version' => 0,
                'status' => Counter::STATUS_ACTIVE,
                'server_time' => now()->toIso8601String(),
            ]);
        }

        $counter = $this->resolveCounter($request);

        if (!$counter) {
            return response()->json([
                'success' => false,
                'error' => 'counter_unclaimed',
                'message' => 'This workstation is not on a counter yet.',
            ], 409);
        }

        return response()->json([
            'success' => true,
            'counter_id' => (int) $counter->id,
            'counter_code' => $counter->counter_code,
            'permission_profile_version' => (int) ($counter->permission_profile_version ?? CounterProfile::VERSION),
            'status' => $counter->status,
            'counter_updated_at' => $counter->updated_at?->toIso8601String(),
            'server_time' => now()->toIso8601String(),
        ]);
    }

    private function blocked(string $code, string $message): JsonResponse
    {
        return response()->json([
            'success' => false,
            'error' => $code,
            'message' => $message,
        ], 403);
    }

    /** No counter and so no profile: nothing narrows what the store itself offers. */
    private function webAdminContext(Request $request): JsonResponse
    {
        $store = \App\Models\Store::find($request->attributes->get('device_store_id'));

        if ($store && !$store->is_active) {
            return $this->blocked('STORE_DISABLED', 'This store is suspended by administration.');
        }

        return response()->json([
            'success' => true,
            'admin_access' => true,
            'counter' => [
                'id' => 0,
                'counter_code' => AdminWebSession::COUNTER_CODE,
                'counter_name' => AdminWebSession::COUNTER_NAME,
                'status' => Counter::STATUS_ACTIVE,
            ],
            'store' => ['id' => $store?->id, 'name' => $store?->name, 'code' => $store?->code],
            'server_time' => now()->toIso8601String(),
        ]);
    }

    /**
     * A counter-claimed token resolves to its own row; a device token resolves
     * through the device it was issued to. Nothing here takes a counter id from
     * the request (IS1).
     */
    private function resolveCounter(Request $request): ?Counter
    {
        if ($id = $request->attributes->get('device_counter_id')) {
            return Counter::with('store')->find($id);
        }

        $device = Device::find($request->attributes->get('device_id'));

        return $device?->counter_id
            ? Counter::with('store')->find($device->counter_id)
            : null;
    }
}
