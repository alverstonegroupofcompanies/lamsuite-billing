<?php

namespace App\Http\Middleware;

use App\Services\Sync\SyncVersionGate;
use App\Support\RequestTenant;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * ONL-007 / UPG-005 (CR 2026-12-05) — a build below the store's floor does not
 * operate: every counter request, read or write, answers 426 "update required".
 *
 * Two doors stay open so the owner can still see the till and the till can
 * say why it is blocked: the heartbeat and the counter's own context.
 * After cutover (`desktop.require_version_header`) a request that does not
 * state its build counts as an old one.
 */
class EnsureAppVersion
{
    private const ALWAYS_OPEN = [
        'api/device-sessions/heartbeat',
        'api/devices/heartbeat',
        'api/counter/context',
    ];

    public function handle(Request $request, Closure $next): Response
    {
        // Only a desktop build is held to the floor; a signed-in user reaching a
        // shared route from the admin panel is not a till.
        $isDevice = $request->attributes->get('device_store_id') !== null
            || $request->attributes->get('device_counter_id') !== null;

        if (!$isDevice || in_array($request->route()?->uri(), self::ALWAYS_OPEN, true)) {
            return $next($request);
        }

        $reported = trim((string) $request->header('X-App-Version', ''));

        if ($reported === '' && !config('desktop.require_version_header')) {
            return $next($request);
        }

        $gate = app(SyncVersionGate::class);
        $storeId = RequestTenant::storeId($request);

        if ($reported !== '' && $gate->supports($reported, $storeId)) {
            return $next($request);
        }

        $min = $gate->minVersion($storeId);
        $build = $reported !== '' ? "This desktop build ({$reported})" : 'This desktop build';

        return response()->json([
            'success' => false,
            'error' => 'APP_VERSION_TOO_OLD',
            'min_version' => $min,
            'message' => "Update required. {$build} is older than {$min}, the minimum this store accepts. Install the update to continue.",
        ], 426);
    }
}
