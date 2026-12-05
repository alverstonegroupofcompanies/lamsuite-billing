<?php

namespace App\Http\Middleware;

use App\Services\Sync\IdempotencyKeyConflict;
use App\Services\Sync\IdempotencyLedger;
use App\Support\RequestTenant;
use Closure;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Auth\AuthenticationException;
use Illuminate\Database\Eloquent\ModelNotFoundException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

/**
 * ONL-001 / R3: every live write door takes one command id. The till sends it
 * as `X-Idempotency-Key`; the legacy body fields are read in the same breath so
 * an older caller's key still lands in the same ledger slot.
 *
 * T2.4 / T2.7: the door is filed once. A retry under the same key and body
 * replays the answer it already gave — same document, same number — and a
 * changed body under a key that saved is a conflict, never a second document.
 * A definite refusal (4xx) saves nothing, so the corrected command may reuse
 * the key.
 */
class RequireIdempotencyKey
{
    public const ERROR_REQUIRED = 'IDEMPOTENCY_KEY_REQUIRED';

    public const ERROR_INVALID = 'IDEMPOTENCY_KEY_INVALID';

    public function __construct(private ?IdempotencyLedger $ledger = null) {}

    public function handle(Request $request, Closure $next): Response
    {
        $key = $request->header('X-Idempotency-Key')
            ?? $request->header('Idempotency-Key')
            ?? $request->input('idempotency_key')
            ?? $request->input('client_command_id')
            ?? $request->input('external_id');

        $key = is_string($key) ? trim($key) : '';

        if ($key === '') {
            return $this->refuse(
                self::ERROR_REQUIRED,
                'This write must carry an Idempotency-Key so a retry can never file it twice.'
            );
        }

        if (preg_match('/^[A-Za-z0-9][A-Za-z0-9._:-]{0,190}$/', $key) !== 1) {
            return $this->refuse(
                self::ERROR_INVALID,
                'The Idempotency-Key must be 1–191 characters of letters, digits, dot, underscore, colon or dash.'
            );
        }

        // Controllers read the command id from here; the raw body stays as the
        // caller sent it so legacy fields keep their old meaning.
        $request->attributes->set('idempotency_key', $key);

        $storeId = RequestTenant::storeId($request);
        if ($storeId === null) {
            // Not bound to a store yet: the door itself will refuse the request,
            // and without a tenant there is no ledger slot to file it in.
            return $next($request);
        }

        $replayed = false;

        try {
            $verdict = $this->ledger()->remember(
                $storeId,
                $key,
                [
                    'route' => $request->method() . ' ' . $request->getPathInfo(),
                    'body' => $request->all(),
                ],
                fn () => $this->file($request, $next),
                $replayed
            );
        } catch (IdempotencyKeyConflict $e) {
            return new JsonResponse([
                'success' => false,
                'code' => $e->codeName,
                'error' => $e->codeName,
                'message' => $e->getMessage(),
            ], 409);
        }

        return $this->reply($request, $verdict, $replayed);
    }

    /** Run the door and turn its answer into a verdict the ledger can file. */
    private function file(Request $request, Closure $next): array
    {
        try {
            $response = $next($request);
        } catch (ValidationException $e) {
            return $this->refusal(422, [
                'success' => false,
                'error' => 'VALIDATION_FAILED',
                'message' => $e->getMessage(),
                'errors' => $e->errors(),
            ]);
        } catch (HttpExceptionInterface $e) {
            return $this->refusal($e->getStatusCode(), [
                'success' => false,
                'error' => 'REQUEST_REFUSED',
                'message' => $e->getMessage() ?: 'The request was refused.',
            ]);
        } catch (ModelNotFoundException $e) {
            return $this->refusal(404, [
                'success' => false,
                'error' => 'NOT_FOUND',
                'message' => 'The record this request names does not exist.',
            ]);
        } catch (AuthorizationException $e) {
            return $this->refusal(403, [
                'success' => false,
                'error' => 'FORBIDDEN',
                'message' => $e->getMessage() ?: 'This action is not allowed.',
            ]);
        } catch (AuthenticationException $e) {
            return $this->refusal(401, [
                'success' => false,
                'error' => 'UNAUTHENTICATED',
                'message' => 'Sign in to make this write.',
            ]);
        }

        $status = $response->getStatusCode();

        // The first caller gets the door's own response (headers and all); the
        // stored verdict is what a replay rebuilds.
        $request->attributes->set('idempotent_write_response', $response);

        if ($status >= 500) {
            // No verdict: the ledger keeps the key in progress and the status
            // read settles it from whether a document actually landed.
            throw new \RuntimeException("The write answered HTTP {$status} without a verdict.");
        }

        $body = $response instanceof JsonResponse ? $response->getData(true) : null;
        $verdict = [
            'http_status' => $status,
            'body' => $body,
        ];

        if ($status >= 400) {
            // A refusal saves nothing; file it as such so a corrected command
            // may come back under the same key.
            $verdict['saved'] = false;

            return $verdict;
        }

        // The document this save produced, when the door declared one.
        $document = $request->attributes->get('written_document');
        if (is_array($document)) {
            $verdict = array_merge($verdict, $document);
        }

        return $verdict;
    }

    private function refusal(int $status, array $body): array
    {
        return [
            'saved' => false,
            'http_status' => $status,
            'body' => $body,
        ];
    }

    private function reply(Request $request, array $verdict, bool $replayed): Response
    {
        // A row settled from its document pointer after its worker died: the
        // document is the authority the till re-reads.
        if (! isset($verdict['http_status'])) {
            return new JsonResponse($verdict, 200);
        }

        if (! $replayed && $request->attributes->get('idempotent_write_response') instanceof Response) {
            return $request->attributes->get('idempotent_write_response');
        }

        $status = (int) $verdict['http_status'];
        $body = $verdict['body'] ?? null;

        if ($replayed) {
            if ($status >= 200 && $status < 300) {
                $status = 200;
            }
            if (is_array($body)) {
                $body['is_idempotent_replay'] = true;
            }
        }

        return new JsonResponse($body, $status);
    }

    private function ledger(): IdempotencyLedger
    {
        return $this->ledger ??= app(IdempotencyLedger::class);
    }

    private function refuse(string $code, string $message): JsonResponse
    {
        return new JsonResponse([
            'success' => false,
            'code' => $code,
            'error' => $message,
            'message' => $message,
        ], 422);
    }
}
