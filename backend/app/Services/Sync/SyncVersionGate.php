<?php

namespace App\Services\Sync;

use App\Models\CompanySetting;

/**
 * SYNC-008 / T7.6: the owner's floor for desktop builds. A build under it may
 * still read, but pushes are refused whole (426) and the heartbeat asks the
 * till to bill read-only until it updates.
 */
class SyncVersionGate
{
    public const DEFAULT_MIN_VERSION = '2.0.21';

    public function minVersion(?int $storeId): string
    {
        $setting = CompanySetting::where('key', 'min_required_desktop_version')
            ->where(function ($q) use ($storeId) {
                if ($storeId) {
                    $q->where('store_id', $storeId)->orWhereNull('store_id');
                } else {
                    $q->whereNull('store_id');
                }
            })
            ->orderByRaw('store_id is null')
            ->latest()
            ->first();

        $version = $setting ? ($setting->value['version'] ?? null) : null;

        return is_string($version) && $version !== '' ? $version : self::DEFAULT_MIN_VERSION;
    }

    public function supports(string $appVersion, ?int $storeId): bool
    {
        return version_compare($appVersion, $this->minVersion($storeId), '>=');
    }

    /**
     * @return array{version: ?string, min_version: string, read_only_billing: bool, reason: ?string}
     */
    public function assess(?string $appVersion, ?int $storeId): array
    {
        $min = $this->minVersion($storeId);
        $version = trim((string) $appVersion);

        if ($version === '') {
            return [
                'version' => null,
                'min_version' => $min,
                'read_only_billing' => true,
                'reason' => 'version_unknown',
            ];
        }

        $outdated = version_compare($version, $min, '<');

        return [
            'version' => $version,
            'min_version' => $min,
            'read_only_billing' => $outdated,
            'reason' => $outdated ? 'outdated' : null,
        ];
    }
}