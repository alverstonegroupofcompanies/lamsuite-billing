<?php

namespace App\Http\Controllers\Api;

use App\Models\CustomerPayment;
use App\Models\Invoice;
use App\Models\Product;
use App\Models\Purchase;
use App\Models\StockLedgerEntry;
use App\Models\Store;
use App\Services\Sync\IdempotencyKeyConflict;
use App\Services\Sync\IdempotencyLedger;
use App\Services\Sync\MasterMergeService;
use App\Services\Sync\SyncEntityRegistry;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

/**
 * SYNC-106/107/108: one item per request, keyed by the client's idempotency key,
 * answered with exactly one of accepted / duplicate / rejected / conflict.
 * The v1 batch doors stay open beside it for the compatibility window.
 */
class SyncPushV2Controller
{
    public function __construct(
        private IdempotencyLedger $ledger,
        private MasterMergeService $merge,
        private SyncController $ingest,
    ) {
    }

    public function push(Request $request): JsonResponse
    {
        $key = trim((string) $request->header('X-Idempotency-Key', ''));
        if ($key === '') {
            return response()->json([
                'success' => false,
                'error' => 'IDEMPOTENCY_KEY_REQUIRED',
                'message' => 'Every push carries an X-Idempotency-Key.',
            ], 400);
        }

        $data = $request->validate([
            'entity_type' => 'required|string|max:40',
            'action' => 'required|string|in:create,update,delete',
            'entity_id' => 'nullable',
            'payload' => 'required|array',
            'base_version' => 'nullable|integer|min:1',
        ]);

        $storeId = RequestTenant::requireStoreId($request);

        $store = Store::find($storeId);
        if ($store && !$store->is_active) {
            return response()->json([
                'success' => false,
                'error' => 'STORE_DISABLED',
                'message' => 'Store is disabled by administration. Synchronization rejected.',
            ], 403);
        }

        // SYN-008 / T7.6: an outdated build may read, not write. Refused before
        // the idempotency ledger so a rejected item leaves no trace to replay.
        $reportedApp = trim((string) $request->header('X-App-Version', ''));
        if ($reportedApp !== '') {
            $gate = app(\App\Services\Sync\SyncVersionGate::class);
            if (! $gate->supports($reportedApp, $storeId)) {
                return response()->json([
                    'success' => false,
                    'error' => 'APP_VERSION_UNSUPPORTED',
                    'min_version' => $gate->minVersion($storeId),
                    'message' => "This desktop build ({$reportedApp}) is older than the minimum the owner requires. Update the app to keep billing.",
                ], 426);
            }
        }

        $body = [
            'entity_type' => $data['entity_type'],
            'action' => $data['action'],
            'entity_id' => isset($data['entity_id']) ? (string) $data['entity_id'] : null,
            'payload' => $data['payload'],
            'base_version' => $data['base_version'] ?? null,
        ];

        try {
            $response = $this->ledger->remember(
                $storeId,
                $key,
                $body,
                fn () => $this->file($request, $storeId, $body)
            );
        } catch (IdempotencyKeyConflict $e) {
            return response()->json([
                'success' => false,
                'error' => $e->codeName,
                'message' => $e->getMessage(),
            ], 409);
        }

        return response()->json($response);
    }

    /** @return array<string, mixed> */
    private function file(Request $request, int $storeId, array $item): array
    {
        $type = (string) $item['entity_type'];
        $action = (string) $item['action'];
        $payload = $item['payload'];
        $entityId = $item['entity_id'] ?? $payload['external_id'] ?? (isset($payload['id']) ? (string) $payload['id'] : null);

        $merge = $this->merge->prepare(
            $type,
            $storeId,
            $payload,
            isset($item['base_version']) ? (int) $item['base_version'] : null,
            $entityId
        );

        if ($merge['status'] === 'conflict') {
            return $this->verdict('conflict', $type, $entityId, [
                'server_version' => $merge['server_version'],
                'diff' => $merge['diff'],
            ]);
        }

        if ($merge['status'] === 'rejected') {
            return $this->verdict('rejected', $type, $entityId, array_filter([
                'server_version' => $merge['server_version'],
                'reason' => $merge['reason'],
                'restore_available' => $merge['reason'] === 'deleted_on_server' ? true : null,
            ], fn ($value) => $value !== null));
        }

        if ($action === 'create') {
            $surviving = $this->duplicateFor($storeId, $type, $payload);
            if ($surviving === null && $merge['existed'] && $merge['record'] !== null) {
                $record = $merge['record'];
                $surviving = array_filter([
                    'id' => $record->getKey(),
                    'external_id' => $record->getAttribute('external_id'),
                    'version' => $record->getAttribute('version'),
                ], fn ($value) => $value !== null);
            }
            if ($surviving !== null) {
                return $this->verdict('duplicate', $type, $entityId, [
                    'duplicate_of' => $surviving,
                    'server_version' => $surviving['version'] ?? null,
                    'merge_offer' => !empty($surviving['merge_offer']),
                ]);
            }
        }

        try {
            $this->ingest->applySyncedItem($request, [
                'entity_type' => $type,
                'action' => $action,
                'entity_id' => $entityId,
                'payload' => $merge['payload'],
            ]);
        } catch (ValidationException $e) {
            return $this->verdict('rejected', $type, $entityId, [
                'reason' => 'validation_failed',
                'field_errors' => $e->validator->errors()->toArray(),
            ]);
        } catch (\Throwable $e) {
            return $this->verdict('rejected', $type, $entityId, [
                'reason' => $e instanceof \InvalidArgumentException ? 'invalid' : 'refused',
                'message' => $e->getMessage(),
            ]);
        }

        $renumbered = $this->ingest->takeRenumberings();
        $serverVersion = $this->serverVersion($storeId, $type, $merge['payload'], $entityId);

        return $this->verdict('accepted', $type, $entityId, array_filter([
            'server_version' => $serverVersion,
            'merged_fields' => $merge['merged_fields'] ?? null,
            'renumbered' => $renumbered !== [] ? $renumbered : null,
        ], fn ($value) => $value !== null));
    }

    /**
     * The record that already exists for a create. True duplicate delivery —
     * a new request key, the same item — lands here instead of a second row.
     *
     * @return array<string, mixed>|null
     */
    private function duplicateFor(int $storeId, string $type, array $payload): ?array
    {
        $externalId = $payload['external_id'] ?? $payload['id'] ?? null;
        $key = $payload['idempotency_key'] ?? $payload['id'] ?? null;

        switch ($type) {
            case 'invoice':
                $query = Invoice::where('store_id', $storeId);
                $invoice = null;
                if ($externalId) {
                    $invoice = (clone $query)->where('external_id', (string) $externalId)->first();
                }
                if (!$invoice && !empty($payload['invoice_number'])) {
                    $invoice = (clone $query)->where('invoice_number', $payload['invoice_number'])->first();
                }

                return $invoice ? [
                    'id' => $invoice->id,
                    'invoice_number' => $invoice->invoice_number,
                    'external_id' => $invoice->external_id,
                ] : null;

            case 'purchase':
                if (!$externalId) {
                    return null;
                }
                $purchase = Purchase::where('store_id', $storeId)
                    ->where('external_id', (string) $externalId)
                    ->first();

                return $purchase ? [
                    'id' => $purchase->id,
                    'external_id' => $purchase->external_id,
                    'version' => $purchase->getAttribute('version'),
                ] : null;

            case 'payment':
                if (!$key) {
                    return null;
                }
                $payment = CustomerPayment::where('store_id', $storeId)
                    ->where('idempotency_key', (string) $key)
                    ->first();

                return $payment ? ['id' => $payment->id, 'amount' => $payment->amount] : null;

            case 'product':
                // Same product under a new external id is caught by the merge
                // record; here we look for a different product wearing the
                // barcode this till just typed — two counters, one shelf item.
                $barcode = trim((string) ($payload['barcode'] ?? ''));
                if ($barcode === '') {
                    return null;
                }
                if ($externalId !== null && Product::where('store_id', $storeId)
                    ->where('external_id', (string) $externalId)
                    ->exists()) {
                    return null;
                }
                $product = Product::where('store_id', $storeId)
                    ->where('barcode', $barcode)
                    ->first();

                return $product ? [
                    'id' => $product->id,
                    'external_id' => $product->external_id,
                    'version' => $product->getAttribute('version'),
                    'barcode' => $barcode,
                    'merge_offer' => true,
                ] : null;

            case 'stock_event':
            case 'stock_adjustment':
                if (!$key) {
                    return null;
                }
                $entry = StockLedgerEntry::where('store_id', $storeId)
                    ->where('idempotency_key', (string) $key)
                    ->first();

                return $entry ? ['id' => $entry->id] : null;

            default:
                return null;
        }
    }

    private function serverVersion(int $storeId, string $type, array $payload, ?string $entityId): ?int
    {
        $modelClass = SyncEntityRegistry::modelClass($type);
        if ($modelClass === null) {
            return null;
        }

        /** @var \Illuminate\Database\Eloquent\Model $probe */
        $probe = new $modelClass();
        $query = $modelClass::query()->where('store_id', $storeId);

        $externalId = $payload['external_id'] ?? null;
        $record = null;
        if ($externalId !== null && \Illuminate\Support\Facades\Schema::hasColumn($probe->getTable(), 'external_id')) {
            $record = (clone $query)->where('external_id', (string) $externalId)->first();
        } elseif ($entityId !== null && is_numeric($entityId)) {
            $record = (clone $query)->whereKey((int) $entityId)->first();
        }

        return $record === null ? null : (int) ($record->getAttribute('version') ?? 1);
    }

    /** @return array<string, mixed> */
    private function verdict(string $status, string $type, ?string $entityId, array $extra = []): array
    {
        return [
            'success' => true,
            'verdict' => array_merge([
                'status' => $status,
                'entity_type' => $type,
                'entity_id' => $entityId,
            ], $extra),
        ];
    }
}