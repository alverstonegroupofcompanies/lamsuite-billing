<?php

namespace App\Http\Controllers\Api;

use App\Models\Product;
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
        private MasterSyncNotifier $mastersChanged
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

        if ($existing = Product::where('store_id', $storeId)->where('barcode', $validated['barcode'])->first()) {
            return response()->json([
                'message' => "Barcode {$validated['barcode']} is already used by \"{$existing->name}\" in this store.",
                'errors' => ['barcode' => ["Barcode {$validated['barcode']} is already used by \"{$existing->name}\" in this store."]],
                'existing_product' => $existing->name,
            ], 422);
        }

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

        if (isset($validated['barcode'])) {
            $clash = Product::where('store_id', $product->store_id)
                ->where('barcode', $validated['barcode'])
                ->where('id', '!=', $product->id)
                ->first();
            if ($clash) {
                throw ValidationException::withMessages([
                    'barcode' => "Barcode {$validated['barcode']} is already used by \"{$clash->name}\" in this store.",
                ]);
            }
        }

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
            'expiry_date' => 'required|date',
            'stock_qty' => 'sometimes|numeric|min:0',
            'mrp' => 'sometimes|numeric',
            'purchase_rate' => 'sometimes|numeric',
            'selling_rate' => 'sometimes|numeric',
            'units_per_pack' => 'sometimes|nullable|integer|min:1',
        ]);

        $actor = $request->user();
        $batch = DB::transaction(function () use ($product, $validated, $actor) {
            $batch = $product->batches()->create($validated + [
                'store_id' => $product->store_id,
                'units_per_pack' => $validated['units_per_pack'] ?? $product->units_per_pack ?? 1,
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

        $validated = $request->validate([
            'units_per_pack' => 'sometimes|nullable|integer|min:1',
            'mrp' => 'sometimes|numeric|min:0',
            'purchase_rate' => 'sometimes|nullable|numeric|min:0',
            'selling_rate' => 'sometimes|numeric|min:0',
            'rack_location' => 'sometimes|nullable|string',
            'shelf_location' => 'sometimes|nullable|string',
        ]);

        $batch->update($validated + ['version' => ((int) $batch->version) + 1]);
        $this->mastersChanged->notify((int) $product->store_id, 'product', (string) $product->id, 'batch_updated');

        return response()->json($batch);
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
