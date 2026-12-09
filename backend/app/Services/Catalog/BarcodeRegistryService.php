<?php

namespace App\Services\Catalog;

use App\Models\Product;
use App\Models\ProductBatch;
use Illuminate\Validation\ValidationException;

/**
 * Store-wide barcode uniqueness & lookup across products (primary + secondary_barcodes)
 * and optional batch-level barcodes.
 */
class BarcodeRegistryService
{
    /**
     * Extract normalized barcode entries from secondary_barcodes (supports string or {code, unit_name}).
     *
     * @return array<int, array{code: string, unit_name: string|null}>
     */
    public static function normalizeSecondary(?array $entries): array
    {
        if (!$entries) {
            return [];
        }

        $out = [];
        foreach ($entries as $entry) {
            if (is_array($entry)) {
                $code = trim((string) ($entry['code'] ?? ''));
                $unit = isset($entry['unit_name']) && trim((string) $entry['unit_name']) !== ''
                    ? trim((string) $entry['unit_name'])
                    : null;
                if ($code !== '') {
                    $out[] = ['code' => $code, 'unit_name' => $unit];
                }
            } else {
                $code = trim((string) $entry);
                if ($code !== '') {
                    $out[] = ['code' => $code, 'unit_name' => null];
                }
            }
        }

        return $out;
    }

    /**
     * Ensure every barcode in $codes is unique within $storeId (excluding $ignoreProductId / $ignoreBatchId).
     * Throws ValidationException naming the conflicting product/batch when a duplicate is found.
     *
     * @param string[] $codes
     */
    public function assertUniqueInStore(
        int $storeId,
        array $codes,
        ?int $ignoreProductId = null,
        ?int $ignoreBatchId = null
    ): void {
        $clean = array_values(array_unique(array_filter(array_map(fn ($c) => trim((string) $c), $codes))));
        if ($clean === []) {
            return;
        }

        $products = Product::where('store_id', $storeId)
            ->select(['id', 'name', 'barcode', 'secondary_barcodes'])
            ->get();

        foreach ($products as $prod) {
            if ($ignoreProductId !== null && (int) $prod->id === $ignoreProductId) {
                continue;
            }
            $prodCodes = [];
            if (is_string($prod->barcode) && trim($prod->barcode) !== '') {
                $prodCodes[] = trim($prod->barcode);
            }
            foreach (self::normalizeSecondary($prod->secondary_barcodes) as $sec) {
                $prodCodes[] = $sec['code'];
            }

            foreach ($clean as $code) {
                foreach ($prodCodes as $existing) {
                    if (strcasecmp($code, $existing) === 0) {
                        throw ValidationException::withMessages([
                            'barcode' => ["Barcode {$code} is already used by \"{$prod->name}\" in this store."],
                        ]);
                    }
                }
            }
        }

        $batchQuery = ProductBatch::where('store_id', $storeId)
            ->whereNotNull('barcode')
            ->where('barcode', '!=', '')
            ->with('product:id,name');

        if ($ignoreBatchId !== null) {
            $batchQuery->where('id', '!=', $ignoreBatchId);
        }

        foreach ($batchQuery->get() as $batch) {
            foreach ($clean as $code) {
                if (strcasecmp($code, trim((string) $batch->barcode)) === 0) {
                    $owner = $batch->product?->name ?? "Product #{$batch->product_id}";
                    throw ValidationException::withMessages([
                        'barcode' => ["Barcode {$code} is already used by batch {$batch->batch_no} of \"{$owner}\" in this store."],
                    ]);
                }
            }
        }
    }

    /**
     * Resolve a scanned barcode in a store to a Product, optional unit_name, and optional ProductBatch.
     *
     * @return array{product: Product, batch: ProductBatch|null, unit_name: string|null}|null
     */
    public function resolve(int $storeId, string $rawCode, bool $allowBatchBarcode = true): ?array
    {
        $code = trim($rawCode);
        if ($code === '') {
            return null;
        }

        if ($allowBatchBarcode) {
            $batch = ProductBatch::where('store_id', $storeId)
                ->whereRaw('LOWER(barcode) = ?', [strtolower($code)])
                ->with('product')
                ->first();
            if ($batch && $batch->product) {
                return [
                    'product' => $batch->product,
                    'batch' => $batch,
                    'unit_name' => $batch->product->unit_name,
                ];
            }
        }

        $primary = Product::where('store_id', $storeId)
            ->whereRaw('LOWER(barcode) = ?', [strtolower($code)])
            ->first();
        if ($primary) {
            return [
                'product' => $primary,
                'batch' => null,
                'unit_name' => $primary->unit_name,
            ];
        }

        $candidates = Product::where('store_id', $storeId)
            ->whereNotNull('secondary_barcodes')
            ->get();

        foreach ($candidates as $prod) {
            foreach (self::normalizeSecondary($prod->secondary_barcodes) as $sec) {
                if (strcasecmp($sec['code'], $code) === 0) {
                    return [
                        'product' => $prod,
                        'batch' => null,
                        'unit_name' => $sec['unit_name'] ?? $prod->unit_name,
                    ];
                }
            }
        }

        return null;
    }
}
