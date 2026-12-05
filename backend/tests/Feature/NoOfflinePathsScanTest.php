<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\Route;
use Tests\TestCase;

/**
 * T5.1 / T5.6 (ONL-001, ONL-008, P-ONLINE-ONLY R6) — the server's half of the
 * no-offline proof.
 *
 * The till's half is frontend/src/noOfflineModules.test.ts: it shows no queue,
 * lease or credential cache survives in phase-1 client code. This shows the
 * server offers no door that a till could use to write, number or sign in
 * without an answer from the store server, and it pins the doors that remain:
 * the legacy intake an upgrading till needs to drain its existing queue. The
 * counter's number lease is gone with T5.2, so no door here lets a till take a
 * number of its own. A new door
 * joining that list, or a cached-credential endpoint coming back, is the failure
 * these scans are for.
 */
class NoOfflinePathsScanTest extends TestCase
{
    /** @return string[] every "METHOD /uri" the router answers */
    private function routeUris(): array
    {
        $uris = [];

        foreach (Route::getRoutes()->getRoutes() as $route) {
            foreach ($route->methods() as $method) {
                if ($method === 'HEAD') {
                    continue;
                }
                $uris[] = $method . ' /api/' . preg_replace('#^api/#', '', $route->uri());
            }
        }

        $uris = array_values(array_unique($uris));
        sort($uris);

        return $uris;
    }

    public function test_no_door_hands_a_till_a_credential_cache(): void
    {
        foreach ($this->routeUris() as $route) {
            $this->assertStringNotContainsString('offline-cache', $route, $route);
            $this->assertStringNotContainsString('offline-credential', $route, $route);
        }

        foreach (glob(app_path('Http/Controllers') . '/*.php') as $file) {
            $this->assertDoesNotMatchRegularExpression(
                '/function\s+\w*(offlineCache|offlineHash|credentialCache)\w*\s*\(/i',
                file_get_contents($file),
                basename($file) . ' serves a credential cache'
            );
        }
    }

    public function test_the_offline_doors_that_remain_are_exactly_the_known_list(): void
    {
        $remaining = array_values(array_filter($this->routeUris(), function (string $route): bool {
            return preg_match('/lease|offline|stranded|sync\/push/i', $route) === 1;
        }));

        sort($remaining);

        $this->assertSame([
            // The intake an upgrading till uses to hand over documents it wrote
            // before phase 1. /api/sync/push/security-audit is the one door the
            // phase-1 till still calls, for the sign-in audit it recorded while
            // it had no link; it is reviewed with the queue drain in T7.1.
            'POST /api/sync/push',
            'POST /api/sync/push/adjustments',
            'POST /api/sync/push/batch',
            'POST /api/sync/push/invoices',
            'POST /api/sync/push/parties',
            'POST /api/sync/push/products',
            'POST /api/sync/push/purchases',
            'POST /api/sync/push/security-audit',
            'POST /api/sync/push/staff',
            'POST /api/sync/push/stock-events',
            'POST /api/sync/push/stranded',
            'POST /api/sync/push/transfers',
        ], $remaining);
    }
}
