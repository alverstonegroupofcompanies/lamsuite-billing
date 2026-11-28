<?php

namespace App\Services\Store;

use App\Models\AuditLog;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use Carbon\Carbon;

/**
 * The remote-reset notice a counter is told about, minus the scopes the store has
 * already outgrown.
 *
 * A reset is not a one-shot message: it is an audit row every pull re-reads, and a
 * till applies any notice it has not seen before. When the owner re-imports masters
 * over that reset — or edits a single rate afterwards — the catalog the response
 * carries is newer than the wipe the same response asks for, so applying the notice
 * in full deletes the very rows that replace it.
 */
class RemoteResetNotice
{
    /**
     * @return array{reset_at: string|null, options: array|null, catalog_superseded: bool}
     */
    public function forStore(?int $storeId): array
    {
        if (!$storeId) {
            return ['reset_at' => null, 'options' => null, 'catalog_superseded' => false];
        }

        $lastReset = AuditLog::where('store_id', $storeId)
            ->where('action', 'remote_store_reset')
            ->latest('id')
            ->first();

        if (!$lastReset) {
            return ['reset_at' => null, 'options' => null, 'catalog_superseded' => false];
        }

        $options = $lastReset->new_values['options'] ?? null;
        $superseded = $this->mastersPostdate($storeId, $lastReset->created_at);
        if ($superseded && is_array($options)) {
            $options['reset_products'] = false;
            $options['reset_customers'] = false;
        }

        return [
            'reset_at' => $lastReset->created_at->toIso8601String(),
            'options' => $options,
            'catalog_superseded' => $superseded,
        ];
    }

    /**
     * Strip the catalog scopes from a store_reset event payload that this notice
     * already superseded, so the event cannot re-wipe what the pull is delivering.
     *
     * @param array<string, mixed>|string|null $clientData
     * @return array<string, mixed>|null
     */
    public function downgradeEventPayload($clientData): ?array
    {
        $payload = is_string($clientData) ? (json_decode($clientData, true) ?: null) : $clientData;
        if (!is_array($payload) || !isset($payload['options']) || !is_array($payload['options'])) {
            return is_array($payload) ? $payload : null;
        }

        $payload['options']['reset_products'] = false;
        $payload['options']['reset_customers'] = false;

        return $payload;
    }

    private function mastersPostdate(int $storeId, Carbon $moment): bool
    {
        foreach ([Product::class, ProductBatch::class, Party::class] as $model) {
            if ($model::where('store_id', $storeId)->where('updated_at', '>', $moment)->exists()) {
                return true;
            }
        }

        return false;
    }
}
