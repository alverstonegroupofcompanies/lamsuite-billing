<?php

namespace Tests\Feature\Writes;

use Illuminate\Routing\Route;
use Tests\TestCase;

/**
 * ONL-004 / ONL-007 / P-ONLINE-ONLY R3, R6 (CR 2026-12-05).
 *
 * Every write a counter can make goes through two gates: the billing gate
 * (store suspended, counter revoked or locked, build below the floor) and the
 * idempotency key, so a timed-out save can be asked about and never runs twice.
 * The scan reads the router rather than a hand-kept list, so a new door that
 * forgets either gate fails here.
 *
 * A route is exempt only for a stated reason: it is how a counter proves who it
 * is or stays alive (it must work while billing is blocked), or it is a legacy
 * offline intake that lives only until the flush window closes.
 */
class CounterWriteDoorCoverageTest extends TestCase
{
    /** "METHOD uri" => reason */
    private const NOT_BILLING = [
        'POST counters/claim' => 'identity: a counter is claimed before it can bill',
        'POST counter/unlock' => 'identity: the PIN that opens a locked screen',
        'POST staff/login' => 'identity',
        'POST staff/logout' => 'identity',
        'POST staff/admin-unlock' => 'identity: owner PIN on a locked staff account',
        'POST device-sessions/heartbeat' => 'presence: a blocked till must still report',
        'POST devices/heartbeat' => 'presence',
        'POST device-sessions/logout' => 'presence',
        'POST devices/logout' => 'presence',
        'POST broadcasting/auth' => 'presence: signs a channel join, writes nothing',
        'POST invoices/{id}/approvals/verify' => 'verification only, writes no document',
        'POST coupons/validate' => 'verification only, writes no document',
        'POST whatsapp/test-connection' => 'no business data',
        'POST data-exchange/preview' => 'dry run, writes nothing',
        'POST device-sessions/{id}/rename' => 'session admin: sets a state, writes no document',
        'POST device-sessions/{id}/lock' => 'session admin',
        'POST device-sessions/{id}/unlock' => 'session admin',
        'POST device-sessions/{id}/revoke' => 'session admin',
        'POST device-sessions/{id}/force-logout' => 'session admin',
        'POST devices/sessions/{id}/expire' => 'session admin',
        'POST devices/sessions/{id}/logout' => 'session admin',
        // Offline-era edit locks (documentLockService); the server's row lock
        // replaces them and both routes go with the till rewrite (T3.3/T4.3).
        'POST invoices/{id}/lock' => 'legacy edit lock, deleted in T4.3',
        'POST invoices/{id}/unlock' => 'legacy edit lock, deleted in T4.3',
    ];

    /**
     * Gated, but today's till still calls these with a plain fetch and no key.
     * They move to the keyed transport in W3 (T2.6/T3.x); this list must be
     * empty before the removal wave (T4) starts. Never add to it.
     */
    private const KEY_AFTER_TILL_REWRITE = [
        'DELETE drafts/{id}', 'PUT drafts/{id}',
        'DELETE held-bills/{id}', 'POST held-bills', 'POST held-bills/{id}/claim',
        'DELETE till/staff/{id}', 'POST till/staff', 'PUT till/staff/{id}',
        'POST till/staff/{id}/reset-pin', 'POST till/staff/{id}/unlock',
        'POST approvals/grant',
        'POST counter/shift/close', 'POST counter/shift/open',
        'POST coupons/redeem', 'POST loyalty/earn', 'POST loyalty/redeem',
        'POST data-exchange/commit',
        'POST settings', 'PUT settings', 'PUT store',
        'POST stores/day-close',
        'POST whatsapp/send-invoice',
        'POST till/migrations/bundle', 'POST till/migrations/precheck', 'POST till/migrations/start',
        'POST till/migrations/{uuid}/reconcile', 'POST till/migrations/{uuid}/rollback',
        'POST till/migrations/{uuid}/cutover',
    ];

    /** Legacy offline intake, deleted at cutover (removal inventory F1/F2). */
    private const LEGACY_INTAKE_PREFIX = 'sync/push';

    /** Routes a counter reaches, by the middleware that authenticates it. */
    private function counterWriteRoutes(): array
    {
        $routes = [];

        /** @var Route $route */
        foreach (app('router')->getRoutes() as $route) {
            $middleware = $route->gatherMiddleware();

            $isCounter = (bool) array_intersect(['device.auth', 'counter.auth'], $middleware);
            if (!$isCounter) {
                continue;
            }

            foreach ($route->methods() as $method) {
                if (in_array($method, ['GET', 'HEAD', 'OPTIONS'], true)) {
                    continue;
                }

                $uri = preg_replace('#^api/#', '', $route->uri());
                $routes["{$method} {$uri}"] = $middleware;
            }
        }

        ksort($routes);

        return $routes;
    }

    private function isLegacyIntake(string $key): bool
    {
        return str_contains($key, ' ' . self::LEGACY_INTAKE_PREFIX);
    }

    public function test_every_counter_write_passes_the_billing_gate(): void
    {
        $missing = [];

        foreach ($this->counterWriteRoutes() as $key => $middleware) {
            if (isset(self::NOT_BILLING[$key]) || in_array('billing.allowed', $middleware, true)) {
                continue;
            }
            $missing[] = $key;
        }

        $this->assertSame([], $missing, "Counter writes without the billing gate:\n" . implode("\n", $missing));
    }

    public function test_every_counter_write_that_files_data_needs_an_idempotency_key(): void
    {
        $missing = [];

        foreach ($this->counterWriteRoutes() as $key => $middleware) {
            if (isset(self::NOT_BILLING[$key]) || $this->isLegacyIntake($key)
                || in_array($key, self::KEY_AFTER_TILL_REWRITE, true)) {
                continue;
            }
            if (!in_array('idempotency', $middleware, true)) {
                $missing[] = $key;
            }
        }

        $this->assertSame([], $missing, "Counter writes without an idempotency key:\n" . implode("\n", $missing));
    }

    public function test_the_transitional_list_only_names_routes_that_still_lack_a_key(): void
    {
        $routes = $this->counterWriteRoutes();

        foreach (self::KEY_AFTER_TILL_REWRITE as $key) {
            $this->assertArrayHasKey($key, $routes, "{$key} is on the transitional list but is not a counter route");
            $this->assertNotContains('idempotency', $routes[$key], "{$key} has its key now: take it off the list");
        }
    }

    public function test_the_exemptions_still_name_real_routes(): void
    {
        $routes = $this->counterWriteRoutes();

        foreach (array_keys(self::NOT_BILLING) as $key) {
            if (in_array($key, ['POST counters/claim', 'POST staff/login'], true)) {
                continue; // public: no counter token yet
            }
            $this->assertArrayHasKey($key, $routes, "{$key} is exempt but no longer a counter route");
        }
    }
}
