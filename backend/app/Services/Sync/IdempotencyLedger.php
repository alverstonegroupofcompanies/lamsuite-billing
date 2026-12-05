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
     * @param  bool|null  $replayed  set to true when the answer was already filed
     * @return array<string, mixed>
     */
    public function remember(int $storeId, string $key, array $requestBody, callable $resolve, ?bool &$replayed = null): array
    {
        $hash = hash('sha256', $this->canonical($requestBody));
        $replayed = false;

        $existing = $this->find($storeId, $key);
        if ($existing !== null) {
            if ($existing->status === 'failed') {
                // The last attempt ended without a verdict (transport fault, 5xx,
                // killed worker) or was refused before saving anything. Nothing
                // landed, so the retry may file afresh — even with a corrected
                // body (an approval granted after a 422 names the same document).
                $existing->forceFill([
                    'status' => 'processing',
                    'outcome' => null,
                    'response' => null,
                    'request_hash' => $hash,
                    'processing_started_at' => now(),
                ])->save();

                $row = $existing;
            } elseif ($existing->status === 'processing' && $this->isStale($existing)) {
                // T2.2: the worker that held this key is gone. The document is
                // the truth: if it landed the key is saved, otherwise the same
                // key may file again — the hash still has to match.
                $this->assertSameRequest($existing, $hash);

                if ($this->documentExists($existing)) {
                    $existing->forceFill([
                        'status' => 'completed',
                        'outcome' => 'saved',
                        'processing_started_at' => null,
                        'expires_at' => now()->addDays(30),
                    ])->save();

                    $replayed = true;

                    return $this->replayFromPointer($existing);
                }

                $existing->forceFill([
                    'outcome' => 'in_progress',
                    'processing_started_at' => now(),
                ])->save();

                $row = $existing;
            } else {
                $replayed = true;

                return $this->replay($existing, $hash);
            }
        }

        if (!isset($row)) {
            try {
                $row = SyncIdempotencyKey::create([
                    'store_id' => $storeId,
                    'idempotency_key' => $key,
                    'entity_type' => $requestBody['entity_type'] ?? null,
                    'entity_id' => isset($requestBody['entity_id']) ? (string) $requestBody['entity_id'] : null,
                    'request_hash' => $hash,
                    'status' => 'processing',
                    'processing_started_at' => now(),
                ]);
            } catch (UniqueConstraintViolationException $e) {
                // Two devices (or a retry racing itself) landed together; the loser
                // reads what the winner is filing.
                $row = $this->find($storeId, $key);
                if ($row === null) {
                    throw $e;
                }

                $replayed = true;

                return $this->replay($row, $hash);
            }
        }

        try {
            $verdict = $resolve();
        } catch (\Throwable $e) {
            // T2.2: an attempt with no verdict stays in progress. The status read
            // (and the reaper) settle it from whether a document actually landed —
            // claiming "not saved" here would be a guess.
            $row->forceFill([
                'outcome' => 'in_progress',
                'processing_started_at' => $row->processing_started_at ?? now(),
                'expires_at' => now()->addDays(30),
            ])->save();

            throw $e;
        }

        // A live door refused with a definite verdict (validation, gate, 404):
        // nothing was saved, and the till may file the corrected command under
        // the same key. The refusal is kept so the status read stays truthful.
        if (($verdict['saved'] ?? true) === false) {
            $row->forceFill([
                'response' => $verdict,
                'status' => 'failed',
                'outcome' => 'not_saved',
                'request_hash' => $hash,
                'processing_started_at' => null,
                'expires_at' => now()->addDays(30),
            ])->save();

            return $verdict;
        }

        $row->forceFill([
            'response' => $verdict,
            'status' => 'completed',
            'outcome' => 'saved',
            'entity_type' => $verdict['verdict']['entity_type'] ?? $row->entity_type,
            'entity_id' => isset($verdict['verdict']['entity_id']) ? (string) $verdict['verdict']['entity_id'] : $row->entity_id,
            'document_table' => $verdict['document_table'] ?? $row->document_table,
            'document_id' => $verdict['document_id'] ?? $row->document_id,
            'document_number' => $verdict['document_number'] ?? $row->document_number,
            'processing_started_at' => null,
            'expires_at' => now()->addDays(30),
        ])->save();

        return $verdict;
    }

    /** Point a completed key at the document it filed (ONL-004 status read). */
    public function markDocument(int $storeId, string $key, string $table, int $id, ?string $number = null): void
    {
        SyncIdempotencyKey::where('store_id', $storeId)
            ->where('idempotency_key', $key)
            ->update([
                'document_table' => $table,
                'document_id' => $id,
                'document_number' => $number,
                'updated_at' => now(),
            ]);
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
        $this->assertSameRequest($row, $hash);

        if ($row->status !== 'completed' || $row->response === null) {
            throw new IdempotencyKeyConflict(
                'IDEMPOTENCY_IN_PROGRESS',
                'A request with this idempotency key is still being filed.'
            );
        }

        return $row->response;
    }

    private function assertSameRequest(SyncIdempotencyKey $row, string $hash): void
    {
        if (!hash_equals((string) $row->request_hash, $hash)) {
            throw new IdempotencyKeyConflict(
                'IDEMPOTENCY_KEY_REUSED',
                'This idempotency key was already used for a different request.'
            );
        }
    }

    private function isStale(SyncIdempotencyKey $row): bool
    {
        $stall = (int) config('numbering.write_stall_minutes', 2);

        return $row->processing_started_at === null
            || $row->processing_started_at->lt(now()->subMinutes($stall));
    }

    private function documentExists(SyncIdempotencyKey $row): bool
    {
        $table = (string) $row->document_table;

        if ($table === '' || $table === 'pending' || !preg_match('/^[a-z_]+$/', $table) || !$row->document_id) {
            return false;
        }

        return \Illuminate\Support\Facades\DB::table($table)->where('id', $row->document_id)->exists();
    }

    /**
     * A key whose document landed but whose worker died before the row was
     * completed. The verdict is rebuilt from the pointer; the document itself
     * is the authority the till will re-read.
     *
     * @return array<string, mixed>
     */
    private function replayFromPointer(SyncIdempotencyKey $row): array
    {
        return [
            'success' => true,
            'replayed' => true,
            'verdict' => [
                'status' => 'accepted',
                'entity_type' => $row->entity_type,
                'entity_id' => $row->entity_id,
            ],
            'document_table' => $row->document_table,
            'document_id' => $row->document_id,
            'document_number' => $row->document_number,
        ];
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