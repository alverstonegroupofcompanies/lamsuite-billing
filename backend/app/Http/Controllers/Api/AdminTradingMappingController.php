<?php

namespace App\Http\Controllers\Api;

use App\Models\AuditLog;
use App\Models\Product;
use App\Models\StoreTradingLink;
use App\Models\TransferProductMapping;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

/**
 * IST-007: the owner's mapping manager for a trading pair. Rows are the same
 * transfer_product_mappings the till's review screen and the stock-transfer
 * flow read, so a choice made in any of the three serves all of them.
 */
class AdminTradingMappingController
{
    use \App\Http\Controllers\Concerns\ScopesTradingAccess;

    public function index(Request $request): JsonResponse
    {
        $validated = $request->validate(['link_id' => 'required|integer']);
        $link = $this->findReadableLink($request, (int) $validated['link_id']);

        $mappings = TransferProductMapping::with(['sourceProduct', 'destProduct'])
            ->where('from_store_id', $link->seller_store_id)
            ->where('to_store_id', $link->buyer_store_id)
            ->orderBy('id')
            ->get();

        return response()->json(['mappings' => $mappings]);
    }

    public function store(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'link_id' => 'required|integer',
            'source_product_id' => 'required|integer',
            'dest_product_id' => 'required|integer',
        ]);

        $link = StoreTradingLink::findOrFail((int) $validated['link_id']);
        $this->assertBothStoresReachable($request, (int) $link->seller_store_id, (int) $link->buyer_store_id);

        $this->assertProductOfStore((int) $validated['source_product_id'], (int) $link->seller_store_id, 'source_product_id');
        $this->assertProductOfStore((int) $validated['dest_product_id'], (int) $link->buyer_store_id, 'dest_product_id');

        $mapping = $this->saveMapping($link, (int) $validated['source_product_id'], (int) $validated['dest_product_id'], $request->user()?->id);

        AuditLog::log(
            'ist_mapping_saved',
            'TransferProductMapping',
            (string) $mapping->id,
            null,
            [
                'link_id' => $link->id,
                'source_product_id' => (int) $validated['source_product_id'],
                'dest_product_id' => (int) $validated['dest_product_id'],
            ],
            (int) $link->buyer_store_id,
            $request->user()?->id
        );

        return response()->json(['success' => true, 'mapping' => $mapping->load(['sourceProduct', 'destProduct'])], 201);
    }

    public function update(Request $request, int $id): JsonResponse
    {
        $mapping = TransferProductMapping::findOrFail($id);
        $this->assertBothStoresReachable($request, (int) $mapping->from_store_id, (int) $mapping->to_store_id);

        $validated = $request->validate(['dest_product_id' => 'required|integer']);
        $this->assertProductOfStore((int) $validated['dest_product_id'], (int) $mapping->to_store_id, 'dest_product_id');

        $before = ['dest_product_id' => (int) $mapping->dest_product_id, 'matched_by' => $mapping->matched_by];
        $mapping->update([
            'dest_product_id' => (int) $validated['dest_product_id'],
            'matched_by' => 'manual',
            'created_by' => $request->user()?->id ?? $mapping->created_by,
        ]);

        AuditLog::log(
            'ist_mapping_saved',
            'TransferProductMapping',
            (string) $mapping->id,
            $before,
            ['dest_product_id' => (int) $validated['dest_product_id'], 'matched_by' => 'manual'],
            (int) $mapping->to_store_id,
            $request->user()?->id
        );

        return response()->json(['success' => true, 'mapping' => $mapping->load(['sourceProduct', 'destProduct'])]);
    }

    public function destroy(Request $request, int $id): JsonResponse
    {
        $mapping = TransferProductMapping::findOrFail($id);
        $this->assertBothStoresReachable($request, (int) $mapping->from_store_id, (int) $mapping->to_store_id);

        $before = $mapping->only(['from_store_id', 'to_store_id', 'source_product_id', 'dest_product_id', 'matched_by']);
        $mapping->delete();

        AuditLog::log(
            'ist_mapping_deleted',
            'TransferProductMapping',
            (string) $id,
            $before,
            null,
            (int) $before['to_store_id'],
            $request->user()?->id
        );

        return response()->json(['success' => true]);
    }

    /**
     * IST-007: bulk import. The UI parses the CSV/Excel sheet into rows; the
     * server resolves each row against the pair's own catalogs and reports
     * per-row outcomes. dry_run answers the same report without writing.
     */
    public function import(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'link_id' => 'required|integer',
            'dry_run' => 'nullable|boolean',
            'rows' => 'required|array|min:1|max:1000',
            'rows.*.source_product_id' => 'nullable|integer',
            'rows.*.source_barcode' => 'nullable|string|max:100',
            'rows.*.source_name' => 'nullable|string|max:255',
            'rows.*.dest_product_id' => 'nullable|integer',
            'rows.*.dest_barcode' => 'nullable|string|max:100',
            'rows.*.dest_name' => 'nullable|string|max:255',
        ]);

        $link = StoreTradingLink::findOrFail((int) $validated['link_id']);
        $this->assertBothStoresReachable($request, (int) $link->seller_store_id, (int) $link->buyer_store_id);

        $dryRun = (bool) ($validated['dry_run'] ?? false);
        $results = [];
        $imported = 0;

        foreach ($validated['rows'] as $i => $row) {
            $source = $this->resolveProduct((int) $link->seller_store_id, $row, 'source');
            $dest = $this->resolveProduct((int) $link->buyer_store_id, $row, 'dest');

            if (!$source || !$dest) {
                $results[] = [
                    'row' => $i + 1,
                    'status' => 'error',
                    'message' => !$source
                        ? 'Seller product not found in the selling store.'
                        : 'Buyer product not found in the receiving store.',
                ];
                continue;
            }

            if (!$dryRun) {
                $this->saveMapping($link, (int) $source->id, (int) $dest->id, $request->user()?->id);
            }
            $imported++;
            $results[] = [
                'row' => $i + 1,
                'status' => 'ok',
                'source_product_id' => (int) $source->id,
                'source_name' => $source->name,
                'dest_product_id' => (int) $dest->id,
                'dest_name' => $dest->name,
            ];
        }

        if (!$dryRun && $imported > 0) {
            AuditLog::log(
                'ist_mappings_imported',
                'StoreTradingLink',
                (string) $link->id,
                null,
                ['imported' => $imported, 'failed' => count($results) - $imported],
                (int) $link->buyer_store_id,
                $request->user()?->id
            );
        }

        return response()->json([
            'success' => true,
            'dry_run' => $dryRun,
            'imported' => $imported,
            'failed' => count($results) - $imported,
            'results' => $results,
        ]);
    }

    /** IST-007: the seller's articles this pair has no saved mapping for yet. */
    public function unmapped(Request $request): JsonResponse
    {
        $validated = $request->validate(['link_id' => 'required|integer']);
        $link = $this->findReadableLink($request, (int) $validated['link_id']);

        $mappedIds = TransferProductMapping::where('from_store_id', $link->seller_store_id)
            ->where('to_store_id', $link->buyer_store_id)
            ->pluck('source_product_id');

        $products = Product::where('store_id', $link->seller_store_id)
            ->whereNotIn('id', $mappedIds)
            ->orderBy('name')
            ->get(['id', 'name', 'barcode', 'hsn_sac_code', 'units_per_pack', 'unit_name']);

        return response()->json(['products' => $products]);
    }

    private function saveMapping(StoreTradingLink $link, int $sourceProductId, int $destProductId, ?int $userId): TransferProductMapping
    {
        $key = [
            'from_store_id' => (int) $link->seller_store_id,
            'to_store_id' => (int) $link->buyer_store_id,
            'source_product_id' => $sourceProductId,
        ];

        // An admin is a person: the manual-wins rule lets this replace any machine match.
        return TransferProductMapping::updateOrCreate($key, [
            'dest_product_id' => $destProductId,
            'matched_by' => 'manual',
            'created_by' => $userId,
        ]);
    }

    private function assertProductOfStore(int $productId, int $storeId, string $field): void
    {
        // @store-scope-ok: the explicit pair choice, validated against the named store
        if (!Product::where('store_id', $storeId)->whereKey($productId)->exists()) {
            throw ValidationException::withMessages([
                $field => ['Pick a product from the ' . ($field === 'source_product_id' ? 'selling' : 'receiving') . ' store\'s catalog.'],
            ]);
        }
    }

    private function resolveProduct(int $storeId, array $row, string $prefix): ?Product
    {
        $query = Product::where('store_id', $storeId);

        if (!empty($row[$prefix . '_product_id'])) {
            return $query->whereKey((int) $row[$prefix . '_product_id'])->first();
        }
        if (!empty($row[$prefix . '_barcode'])) {
            return $query->where('barcode', trim((string) $row[$prefix . '_barcode']))->first();
        }
        if (!empty($row[$prefix . '_name'])) {
            $name = mb_strtolower(trim((string) $row[$prefix . '_name']));

            return $query->get()->first(fn (Product $p) => mb_strtolower(trim((string) $p->name)) === $name);
        }

        return null;
    }
}