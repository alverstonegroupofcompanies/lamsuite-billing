<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * T0.3 / DOC-013: the legacy offline push doors stop filing documents once the
 * store has switched. The switch is configuration, so a rollback can turn them
 * back on without a deploy.
 */
class EnsureLegacyDocumentDoorsEnabled
{
    public function handle(Request $request, Closure $next): Response
    {
        if (config('numbering.legacy_doors', true)) {
            return $next($request);
        }

        return new JsonResponse([
            'success' => false,
            'code' => 'LEGACY_DOOR_RETIRED',
            'error' => 'This offline upload path is retired. The desktop app must be updated to bill online.',
            'message' => 'This offline upload path is retired. The desktop app must be updated to bill online.',
        ], 410);
    }
}
