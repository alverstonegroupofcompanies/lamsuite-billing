<?php

use App\Exceptions\BusinessRuleException;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        api: __DIR__.'/../routes/api.php',
        commands: __DIR__.'/../routes/console.php',
        channels: __DIR__.'/../routes/channels.php',
        health: '/up',
    )
    ->withMiddleware(function (Middleware $middleware) {
        $middleware->trustProxies(at: '*');

        // Older POS builds send local registry keys ("store_main") in place of
        // server store ids. Normalize them once for every API request so public
        // terminal endpoints never fall back to another tenant's store.
        $middleware->api(prepend: [
            \App\Http\Middleware\NormalizeStoreContext::class,
        ]);

        $middleware->validateCsrfTokens(except: [
            'api/*',
            'lan/*',
            'sanctum/csrf-cookie',
        ]);

        $middleware->alias([
            'rbac' => \App\Http\Middleware\CheckRoleAndPermission::class,
            'scope.store' => \App\Http\Middleware\ScopeStore::class,
            'ip.allowlist' => \App\Http\Middleware\CheckIpAllowlist::class,
            'portal.auth' => \App\Http\Middleware\AuthenticatePortal::class,
            'device.auth' => \App\Http\Middleware\AuthenticateDevice::class,
            // SYNC-02: the one door a recently retired workstation may still use.
            'retired.device' => \App\Http\Middleware\AuthenticateRetiredDevice::class,
            'counter.auth' => \App\Http\Middleware\AuthenticateCounterOrUser::class,
            // PRF-003: the profile is applied by the server, after whichever
            // principal opened the route, and fails closed on an undeclared one.
            'counter.profile' => \App\Http\Middleware\AuthenticateCounterProfile::class,
            // T0.3: offline document upload doors retire once a store has switched.
            'legacy.doors' => \App\Http\Middleware\EnsureLegacyDocumentDoorsEnabled::class,
            // ONL-001: every live write door carries one command id.
            'idempotency' => \App\Http\Middleware\RequireIdempotencyKey::class,
            // ONL-007 / R7: a suspended store, a retired counter or an old build
            // refuses the write here with its own code; reads stay open.
            'billing.allowed' => \App\Http\Middleware\EnsureBillingAllowed::class,
            // ONL-007 / UPG-005: a build below the floor does not operate at all.
            'app.version' => \App\Http\Middleware\EnsureAppVersion::class,
            // 'session.timeout' => \App\Http\Middleware\CheckSessionTimeout::class,
        ]);
    })
    ->withExceptions(function (Exceptions $exceptions) {
        $exceptions->render(function (BusinessRuleException $e) {
            return $e->render();
        });

        // API clients get the message, never the server's file paths or trace.
        // This holds even when a deployment accidentally leaves APP_DEBUG on;
        // the full exception still reaches the log.
        $exceptions->respond(function ($response, Throwable $e, Request $request) {
            if (! $request->is('api/*') || ! $response instanceof JsonResponse) {
                return $response;
            }

            $data = $response->getData(true);
            if (! is_array($data)) {
                return $response;
            }

            $response->setData(array_diff_key($data, array_flip(['exception', 'file', 'line', 'trace'])));

            return $response;
        });
    })->create();
