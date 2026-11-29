<?php

namespace App\Services\Sync;

use App\Models\SyncIdempotencyKey;
use Illuminate\Database\UniqueConstraintViolationException;

/** The same key was sent with a different body, or is still being filed. */
class IdempotencyKeyConflict extends \RuntimeException
{
    public function __construct(public readonly string $codeName, string $message)
    {
        parent::__construct($message);
    }
}

/**
 * SYNC-106: a write carries a key; the server files it once and replays the
 * verdict it already gave for every retry under the same key. The key is
 * store-scoped, so two tills with their own counters never share a slot.
 */
class IdempotencyLedger
{
    /**
     * @param  array<string, mixed>  $requestBody  everything the verdict depends on
     * @param  callable(): array<string, mixed>  $resolve
     * @return array<string, mixed>
     */
    public function remember(int $storeId, string $key, array $requestBody, callable $resolve): array
    {
        $hash = hash('sha256', $this->canonical($requestBody));

        $existing = $this->find($storeId, $key);
        if ($existing !== null) {
            return $this->replay($existing, $hash);
        }

        try {
            $row = SyncIdempotencyKey::create([
                'store_id' => $storeId,
                'idempotency_key' => $key,
                'entity_type' => $requestBody['entity_type'] ?? null,
                'entity_id' => isset($requestBody['entity_id']) ? (string) $requestBody['entity_id'] : null,
                'request_hash' => $hash,
                'status' => 'processing',
            ]);
        } catch (UniqueConstraintViolationException $e) {
            // Two devices (or a retry racing itself) landed together; the loser
            // reads what the winner is filing.
            $row = $this->find($storeId, $key);
            if ($row === null) {
                throw $e;
            }

            return $this->replay($row, $hash);
        }

        try {
            $verdict = $resolve();
        } catch (\Throwable $e) {
            // A fault before a verdict exists is not an answer: drop the slot so
            // the client's retry files the item instead of replaying nothing.
            $row->delete();
            throw $e;
        }

        $row->forceFill([
            'response' => $verdict,
            'status' => 'completed',
            'entity_type' => $verdict['verdict']['entity_type'] ?? $row->entity_type,
            'entity_id' => isset($verdict['verdict']['entity_id']) ? (string) $verdict['verdict']['entity_id'] : $row->entity_id,
            'expires_at' => now()->addDays(30),
        ])->save();

        return $verdict;
    }

    private function find(int $storeId, string $key): ?SyncIdempotencyKey
    {
        return SyncIdempotencyKey::where('store_id', $storeId)
            ->where('idempotency_key', $key)
            ->first();
    }

    /** @return array<string, mixed> */
    private function replay(SyncIdempotencyKey $row, string $hash): array
    {
        if (!hash_equals((string) $row->request_hash, $hash)) {
            throw new IdempotencyKeyConflict(
                'IDEMPOTENCY_KEY_REUSED',
                'This idempotency key was already used for a different request.'
            );
        }

        if ($row->status !== 'completed' || $row->response === null) {
            throw new IdempotencyKeyConflict(
                'IDEMPOTENCY_IN_PROGRESS',
                'A request with this idempotency key is still being filed.'
            );
        }

        return $row->response;
    }

    /** Key order is not part of the request: the same body in any order is the same body. */
    private function canonical(mixed $value): string
    {
        if (is_array($value)) {
            if (array_is_list($value)) {
                return '[' . implode(',', array_map(fn ($v) => $this->canonical($v), $value)) . ']';
            }

            ksort($value);

            return '{' . implode(',', array_map(
                fn ($k, $v) => json_encode((string) $k) . ':' . $this->canonical($v),
                array_keys($value),
                array_values($value)
            )) . '}';
        }

        return json_encode($value, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) ?: 'null';
    }
}