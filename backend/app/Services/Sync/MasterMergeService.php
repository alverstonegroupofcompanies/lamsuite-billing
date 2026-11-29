<?php

namespace App\Services\Sync;

use App\Models\ChangeLog;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\Schema;

/**
 * SYNC-108: a master edited on a till is filed against the version the till
 * started from. A field the server touched since then keeps the server's value;
 * a field only the till touched takes the till's value; a field both sides
 * changed is a conflict and nothing is applied for that item.
 */
class MasterMergeService
{
    private const IGNORED_FIELDS = [
        'id', 'external_id', 'store_id', 'version', 'created_at', 'updated_at',
        'changed_fields', 'base_version', 'idempotency_key', 'client_timestamp',
        'sync_state', 'permission_profile_version', 'batches',
    ];

    /**
     * @return array{
     *   status: 'accepted'|'conflict'|'rejected',
     *   payload: array<string, mixed>,
     *   server_version: ?int,
     *   existed: bool,
     *   record: ?Model,
     *   diff?: array<string, array{local: mixed, server: mixed}>,
     *   merged_fields?: list<string>,
     *   reason?: string
     * }
     */
    public function prepare(string $type, int $storeId, array $payload, ?int $baseVersion, ?string $entityId = null): array
    {
        $modelClass = SyncEntityRegistry::modelClass($type);
        if ($modelClass === null) {
            return $this->accepted($payload, null, false, null);
        }

        $current = $this->currentRecord($modelClass, $storeId, $payload, $entityId);

        if ($current === null) {
            if ($baseVersion !== null) {
                // The till edited a row that is gone here. Bringing it back
                // silently would undo the owner's delete; the till is offered
                // a restore instead.
                return [
                    'status' => 'rejected',
                    'payload' => $payload,
                    'server_version' => null,
                    'existed' => false,
                    'record' => null,
                    'reason' => 'deleted_on_server',
                ];
            }

            return $this->accepted($payload, null, false, null);
        }

        $serverVersion = (int) ($current->getAttribute('version') ?? 1);
        // The version is the server's to hand out; a till that sends its own
        // stale copy must not pull the counter back a revision.
        $payload['version'] = $serverVersion;

        if ($baseVersion === null) {
            return $this->accepted($payload, $serverVersion, true, $current);
        }

        if ($baseVersion > $serverVersion) {
            return [
                'status' => 'rejected',
                'payload' => $payload,
                'server_version' => $serverVersion,
                'existed' => true,
                'record' => $current,
                'reason' => 'base_version_ahead',
            ];
        }

        if ($baseVersion === $serverVersion) {
            return $this->accepted($payload, $serverVersion, true, $current);
        }

        $serverChanged = $this->serverChangedFields($storeId, $type, (string) $current->getKey(), $baseVersion);
        $localChanged = $this->localChangedFields($payload, $current);

        $diff = [];
        foreach ($localChanged as $field) {
            if (!in_array($field, $serverChanged, true)) {
                continue;
            }
            $localValue = $payload[$field] ?? null;
            $serverValue = $current->getAttribute($field);
            if (!$this->sameValue($localValue, $serverValue)) {
                $diff[$field] = [
                    'local' => $this->presentable($localValue),
                    'server' => $this->presentable($serverValue),
                ];
            }
        }

        if ($diff !== []) {
            return [
                'status' => 'conflict',
                'payload' => $payload,
                'server_version' => $serverVersion,
                'existed' => true,
                'record' => $current,
                'diff' => $diff,
            ];
        }

        // Nothing the till touched collides with the server's own edits: send
        // the server's row with only the till's fields laid over it.
        $merged = $current->toArray();
        unset($merged['id']);
        foreach ($localChanged as $field) {
            if (array_key_exists($field, $payload)) {
                $merged[$field] = $payload[$field];
            }
        }

        $merged['version'] = $serverVersion;

        return [
            'status' => 'accepted',
            'payload' => array_merge($payload, $merged),
            'server_version' => $serverVersion,
            'existed' => true,
            'record' => $current,
            'merged_fields' => $localChanged,
        ];
    }

    /** @param class-string<Model> $modelClass */
    private function currentRecord(string $modelClass, int $storeId, array $payload, ?string $entityId): ?Model
    {
        /** @var Model $probe */
        $probe = new $modelClass();
        $query = $modelClass::query()->where('store_id', $storeId);

        $externalId = $payload['external_id'] ?? null;
        if ($externalId !== null && Schema::hasColumn($probe->getTable(), 'external_id')) {
            return (clone $query)->where('external_id', (string) $externalId)->first();
        }

        $id = $payload['id'] ?? $entityId;
        if ($id !== null && is_numeric($id)) {
            return (clone $query)->whereKey((int) $id)->first();
        }

        return null;
    }

    /** @return list<string> */
    private function serverChangedFields(int $storeId, string $type, string $entityId, int $baseVersion): array
    {
        $rows = ChangeLog::where('store_id', $storeId)
            ->where('entity_type', $type)
            ->where('entity_id', $entityId)
            ->where('version', '>', $baseVersion)
            ->get(['op', 'changed_fields']);

        $fields = [];
        foreach ($rows as $row) {
            if ($row->op === 'created' || $row->op === 'snapshot') {
                continue;
            }
            if ($row->changed_fields === null) {
                // A bulk path that did not name its fields could have touched
                // anything; treat it as touching everything it wrote.
                continue;
            }
            foreach ($row->changed_fields as $field) {
                $fields[$field] = true;
            }
        }

        return array_keys($fields);
    }

    /** @return list<string> */
    private function localChangedFields(array $payload, Model $current): array
    {
        $named = $payload['changed_fields'] ?? null;
        if (is_array($named) && $named !== []) {
            $candidates = $named;
        } else {
            $candidates = array_keys($payload);
        }

        $table = $current->getTable();

        return array_values(array_filter(
            $candidates,
            fn ($field) => is_string($field)
                && !in_array($field, self::IGNORED_FIELDS, true)
                && Schema::hasColumn($table, $field)
        ));
    }

    /** The diff is read by people and by the resolver UI: a decimal is a number. */
    private function presentable(mixed $value): mixed
    {
        if (is_numeric($value) && !is_bool($value)) {
            $number = (float) $value;

            return floor($number) === $number && abs($number) < PHP_INT_MAX ? (int) $number : $number;
        }

        return $value;
    }

    private function sameValue(mixed $a, mixed $b): bool
    {
        if (is_array($a) || is_array($b)) {
            return json_encode($a) === json_encode($b);
        }
        if (is_bool($a) || is_bool($b)) {
            return (bool) $a === (bool) $b;
        }
        if (is_numeric($a) && is_numeric($b)) {
            return (float) $a === (float) $b;
        }

        return (string) ($a ?? '') === (string) ($b ?? '');
    }

    /** @return array<string, mixed> */
    private function accepted(array $payload, ?int $serverVersion, bool $existed, ?Model $record): array
    {
        return [
            'status' => 'accepted',
            'payload' => $payload,
            'server_version' => $serverVersion,
            'existed' => $existed,
            'record' => $record,
        ];
    }
}