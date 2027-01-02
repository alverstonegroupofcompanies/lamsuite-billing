<?php

namespace App\Http\Controllers\Api;

use App\Models\ProductBatch;
use App\Models\AuditLog;
use App\Models\Product;
use App\Services\Catalog\BarcodeRegistryService;
use App\Services\Masters\MasterSyncNotifier;
use App\Services\Stock\StockLedgerService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

class ProductController
{
    public function __construct(
        private StockLedgerService $stockLedger,
        private MasterSyncNotifier $mastersChanged,
        private BarcodeRegistryService $barcodes
    ) {
    }

    public function index(Request $request): JsonResponse
    {
        $storeId = $this->resolveStoreId($request);
        $query = $request->query('query');

        $builder = Product::with('batches')
            ->where('store_id', $storeId)
            ->where('is_active', true);

        if ($query) {
            $builder->where(function ($q) use ($query) {
                $q->where('name', 'like', "%{$query}%")
                  ->orWhere('barcode', 'like', "%{$query}%");
            });
        }

        return response()->json($builder->paginate(25));
    }

    public function store(Request $request): JsonResponse
    {
        $storeId = $this->resolveStoreId($request);

        $validated = $request->validate($this->writeRules(onCreate: true));

        $codes = array_filter([
            $validated['barcode'] ?? null,
            ...array_column(BarcodeRegistryService::normalizeSecondary($validated['secondary_barcodes'] ?? null), 'code'),
        ]);
        $this->barcodes->assertUniqueInStore($storeId, $codes);

        $product = Product::create($validated + ['store_id' => $storeId]);
        $this->mastersChanged->notify($storeId, 'product', (string) $product->id, 'created');

        return response()->json($product, 201);
    }

    public function show(Request $request, string $id): JsonResponse
    {
        $product = $this->findScopedProduct($request, $id)->load('batches');
        return response()->json($product);
    }

    public function update(Request $request, string $id): JsonResponse
    {
        $product = $this->findScopedProduct($request, $id);

        $validated = $request->validate($this->writeRules());

        $codes = array_filter([
            $validated['barcode'] ?? null,
            ...array_column(BarcodeRegistryService::normalizeSecondary($validated['secondary_barcodes'] ?? null), 'code'),
        ]);
        $this->barcodes->assertUniqueInStore((int) $product->store_id, $codes, (int) $product->id);

        $product->update($validated);
        $this->mastersChanged->notify((int) $product->store_id, 'product', (string) $product->id);

        return response()->json($product);
    }

    public function destroy(Request $request, string $id): JsonResponse
    {
        $product = $this->findScopedProduct($request, $id);
        $product->update(['is_active' => false]);
        $this->mastersChanged->notify((int) $product->store_id, 'product', (string) $product->id, 'archived');

        return response()->json(['success' => true]);
    }

    public function addBatch(Request $request, string $id): JsonResponse
    {
        $product = $this->findScopedProduct($request, $id);

        $validated = $request->validate([
            'batch_no' => 'required|string',
            'mfg_date' => 'sometimes|nullable|date',
            'expiry_date' => 'required|date',
            'stock_qty' => 'sometimes|numeric|min:0',
            'mrp' => 'sometimes|numeric',
            'purchase_rate' => 'sometimes|numeric',
            'selling_rate' => 'sometimes|numeric',
            'units_per_pack' => 'sometimes|nullable|integer|min:1',
            'scheme_rule' => 'sometimes|nullable|string|max:50',
            'mrp_includes_tax' => 'sometimes|boolean',
            'manufacturer_id' => 'sometimes|nullable|string|max:64',
            'manufacturer_name' => 'sometimes|nullable|string|max:150',
            'status' => 'sometimes|in:active,blocked,quarantined,expired',
            'status_reason' => 'sometimes|nullable|string|max:255',
            'barcode' => 'sometimes|nullable|string|max:100',
            'rack_location' => 'sometimes|nullable|string|max:50',
            'shelf_location' => 'sometimes|nullable|string|max:50',
        ]);

        if (!empty($validated['barcode'])) {
            $this->barcodes->assertUniqueInStore((int) $product->store_id, [$validated['barcode']]);
        }

        $actor = $request->user();
        $batch = DB::transaction(function () use ($product, $validated, $actor) {
            $batch = $product->batches()->create($validated + [
                'store_id' => $product->store_id,
                'units_per_pack' => $validated['units_per_pack'] ?? $product->units_per_pack ?? 1,
                'status' => $validated['status'] ?? 'active',
            ]);
            $this->stockLedger->postOpeningStock($batch, $actor);

            return $batch;
        });

        $this->mastersChanged->notify((int) $product->store_id, 'product', (string) $product->id, 'batch_added');

        return response()->json($batch, 201);
    }

    public function updateBatch(Request $request, string $id, string $batchId): JsonResponse
    {
        $product = $this->findScopedProduct($request, $id);
        $batch = $product->batches()->whereKey($batchId)->firstOrFail();
        $oldStatus = strtolower((string) ($batch->status ?? 'active'));

        $validated = $request->validate([
            'batch_no' => 'sometimes|required|string|max:50',
            'mfg_date' => 'sometimes|nullable|date',
            'expiry_date' => 'sometimes|required|date',
            'units_per_pack' => 'sometimes|nullable|integer|min:1',
            'mrp' => 'sometimes|numeric|min:0',
            'purchase_rate' => 'sometimes|nullable|numeric|min:0',
            'selling_rate' => 'sometimes|numeric|min:0',
            'scheme_rule' => 'sometimes|nullable|string|max:50',
            'mrp_includes_tax' => 'sometimes|boolean',
            'manufacturer_id' => 'sometimes|nullable|string|max:64',
            'manufacturer_name' => 'sometimes|nullable|string|max:150',
            'status' => 'sometimes|in:active,blocked,quarantined,expired',
            'status_reason' => 'sometimes|nullable|string|max:255',
            'barcode' => 'sometimes|nullable|string|max:100',
            'rack_location' => 'sometimes|nullable|string|max:50',
            'shelf_location' => 'sometimes|nullable|string|max:50',
        ]);

        if (isset($validated['batch_no']) && strcasecmp($validated['batch_no'], (string) $batch->batch_no) !== 0) {
            $this->assertBatchCanBeRenamed($product, $batch, $validated['batch_no']);
        }

        if (!empty($validated['barcode'])) {
            $this->barcodes->assertUniqueInStore((int) $product->store_id, [$validated['barcode']], null, (int) $batch->id);
        }

        if (isset($validated['status']) && strtolower($validated['status']) !== $oldStatus) {
            if (trim((string) ($validated['status_reason'] ?? '')) === '') {
                throw ValidationException::withMessages([
                    'status_reason' => ['A reason is required when changing batch status.'],
                ]);
            }
        }

        $oldData = $batch->toArray();
        $batch->update($validated + ['version' => ((int) $batch->version) + 1]);

        if (isset($validated['status']) && strtolower($validated['status']) !== $oldStatus) {
            AuditLog::log(
                'batch_status_changed',
                'ProductBatch',
                (string) $batch->id,
                ['status' => $oldStatus, 'status_reason' => $oldData['status_reason'] ?? null],
                ['status' => $batch->status, 'status_reason' => $batch->status_reason],
                (int) $product->store_id
            );
        }

        $this->mastersChanged->notify((int) $product->store_id, 'product', (string) $product->id, 'batch_updated');

        return response()->json($batch);
    }

    /** Bills and purchases name their batch by number, so a used number stays. */
    private function assertBatchCanBeRenamed(Product $product, ProductBatch $batch, string $batchNo): void
    {
        $error = null;
        if ($product->batches()->whereKeyNot($batch->id)->where('batch_no', $batchNo)->exists()) {
            $error = "This product already has batch {$batchNo}.";
        } else {
            foreach (['invoice_items', 'purchase_items'] as $table) {
                if (DB::table($table)->where('product_id', $product->id)->where('batch_no', $batch->batch_no)->exists()) {
                    $error = 'This batch is already on a bill or purchase, so its number cannot be changed.';
                    break;
                }
            }
        }

        if ($error !== null) {
            throw ValidationException::withMessages(['batch_no' => [$error]]);
        }
    }

    public function attachBarcode(Request $request, string $id): JsonResponse
    {
        $product = $this->findScopedProduct($request, $id);
        $validated = $request->validate([
            'barcode' => 'required|string|max:100',
            'unit_name' => 'nullable|string|max:50',
        ]);

        $code = trim($validated['barcode']);
        $unit = isset($validated['unit_name']) && trim($validated['unit_name']) !== ''
            ? trim($validated['unit_name'])
            : null;

        $this->barcodes->assertUniqueInStore((int) $product->store_id, [$code], (int) $product->id);

        $existing = BarcodeRegistryService::normalizeSecondary($product->secondary_barcodes);
        $alreadyOnProduct = strcasecmp((string) $product->barcode, $code) === 0
            || collect($existing)->contains(fn ($e) => strcasecmp($e['code'], $code) === 0);

        if (!$alreadyOnProduct) {
            $existing[] = $unit ? ['code' => $code, 'unit_name' => $unit] : $code;
            $product->update([
                'secondary_barcodes' => $existing,
                'version' => ((int) $product->version) + 1,
            ]);
            $this->mastersChanged->notify((int) $product->store_id, 'product', (string) $product->id, 'updated');
        }

        return response()->json($product->fresh('batches'));
    }

    public function resolveBarcode(Request $request): JsonResponse
    {
        $storeId = $this->resolveStoreId($request);
        $code = trim((string) $request->query('code', ''));
        $allowBatch = filter_var($request->query('allow_batch_barcode', 'true'), FILTER_VALIDATE_BOOLEAN);

        $resolved = $this->barcodes->resolve($storeId, $code, $allowBatch);
        if (!$resolved) {
            return response()->json([
                'found' => false,
                'barcode' => $code,
            ], 404);
        }

        return response()->json([
            'found' => true,
            'barcode' => $code,
            'unit_name' => $resolved['unit_name'],
            'product' => $resolved['product']->load('batches'),
            'batch' => $resolved['batch'],
        ]);
    }

    private function findScopedProduct(Request $request, string $id): Product
    {
        return Product::where('store_id', $this->resolveStoreId($request))->findOrFail($id);
    }

    /**
     * One list for both doors. A create that quietly dropped `strength` or the
     * loose-sale rates left the till with a row it had to re-edit in the panel,
     * and two rule lists drift apart on the first field someone adds to one.
     *
     * @return array<string, string>
     */
    private function writeRules(bool $onCreate = false): array
    {
        $core = $onCreate ? 'required' : 'sometimes';

        return [
            'barcode' => $core . '|string',
            'name' => $core . '|string',
            'mrp' => $core . '|numeric',
            'sel_rate' => $core . '|numeric',
            'gst_percent' => $core . '|numeric',
            'print_name' => 'sometimes|nullable|string',
            'generic_name' => 'sometimes|nullable|string',
            'strength' => 'sometimes|nullable|string',
            'secondary_barcodes' => 'sometimes|nullable|array',
            'hsn_sac_code' => 'sometimes|nullable|string',
            'category_id' => 'sometimes|nullable|string',
            'brand_id' => 'sometimes|nullable|string',
            'manufacturer_id' => 'sometimes|nullable|string',
            'unit_id' => 'sometimes|nullable|string',
            'unit_name' => 'sometimes|nullable|string',
            'sub_unit_name' => 'sometimes|nullable|string',
            'precision' => 'sometimes|nullable|integer|min:0|max:6',
            'ptr' => 'sometimes|nullable|numeric',
            'pts' => 'sometimes|nullable|numeric',
            'ptss' => 'sometimes|nullable|numeric',
            'units_per_pack' => 'sometimes|nullable|integer',
            'allow_loose_sale' => 'sometimes|boolean',
            'loose_only' => 'sometimes|nullable|boolean',
            'loose_mrp' => 'sometimes|nullable|numeric',
            'loose_selling_rate' => 'sometimes|nullable|numeric',
            'rack_location' => 'sometimes|nullable|string',
            'shelf_location' => 'sometimes|nullable|string',
            'reorder_level' => 'sometimes|nullable|numeric',
            'schedule_code' => 'sometimes|nullable|string',
            'drug_schedule_id' => 'sometimes|nullable|string',
            'external_id' => 'sometimes|nullable|string',
            'is_active' => 'sometimes|boolean',
        ];
    }

    private function resolveStoreId(Request $request): int
    {
        // A paired device may only act against the store its token was issued for.
        $deviceStoreId = $request->attributes->get('device_store_id');
        if (!empty($deviceStoreId)) {
            return (int) $deviceStoreId;
        }

        $candidate = $request->header('X-Store-Id') ?: $request->header('Store-Id');
        if (!$candidate && $request->user()) {
            $candidate = $request->user()->store_id;
        }
        if (!$candidate) {
            throw ValidationException::withMessages([
                'store_id' => 'A store context is required (X-Store-Id header).',
            ]);
        }

        $storeId = (int) $candidate;
        $user = $request->user();
        if ($user && !empty($user->allowed_store_ids) && !in_array($storeId, array_map('intval', $user->allowed_store_ids))) {
            abort(403, 'You are not allowed to operate on this store.');
        }

        return $storeId;
    }
}
