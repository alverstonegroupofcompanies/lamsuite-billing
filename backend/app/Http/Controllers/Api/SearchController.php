<?php

namespace App\Http\Controllers\Api;

use App\Models\Counter;
use App\Models\Party;
use App\Models\Product;
use App\Models\Salesperson;
use App\Models\Store;
use App\Support\PharmacistRule;
use App\Support\RequestTenant;
use App\Support\SalespersonBillRule;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * ONL-006 — the server answers the counter's type-ahead.
 *
 * Every answer is store-scoped, prefix-indexed (so the query uses the
 * `(store_id, name)` / `(store_id, barcode)` indexes rather than a table scan)
 * and timed: the duration rides in `took_ms` and on `X-Search-Time-Ms` so ADR
 * 0004 can read real numbers from the till's own connection.
 */
class SearchController
{
    private const DEFAULT_LIMIT = 20;

    private const MAX_LIMIT = 100;

    public function products(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $query = trim((string) $request->query('query', ''));
        $limit = $this->limit($request);

        $started = hrtime(true);

        $builder = Product::query()
            ->where('store_id', $storeId)
            ->where('is_active', true)
            ->select([
                'id', 'barcode', 'name', 'print_name', 'generic_name',
                'mrp', 'sel_rate', 'ptr', 'pts', 'gst_percent', 'units_per_pack',
                'rack_location', 'shelf_location', 'current_stock', 'version', 'updated_at',
            ])
            // ONL-006: whether there is stock to sell, without loading batches on
            // every keystroke; the batch list loads when a product is chosen.
            ->withCount(['batches as batches_in_stock' => fn ($q) => $q->where('stock_qty', '>', 0)]);

        if ($query !== '') {
            $builder->where(function ($q) use ($query) {
                $q->where('barcode', 'like', $query . '%')
                    ->orWhere('name', 'like', $query . '%')
                    ->orWhere('generic_name', 'like', $query . '%');
            });
        }

        $rows = $builder->orderBy('name')->limit($limit)->get();

        return $this->timed([
            'success' => true,
            'products' => $rows,
        ], $started);
    }

    public function parties(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $query = trim((string) $request->query('query', ''));
        $limit = $this->limit($request);

        $started = hrtime(true);

        $builder = Party::query()
            ->where('type', 'customer')
            ->where('is_active', true)
            ->where(function ($q) use ($storeId) {
                $q->where('store_id', $storeId)->orWhereNull('store_id');
            })
            ->select([
                'id', 'name', 'phone', 'gstin', 'reg_no', 'credit_limit',
                'current_balance', 'version', 'updated_at',
            ]);

        if ($query !== '') {
            $builder->where(function ($q) use ($query) {
                $q->where('name', 'like', $query . '%')
                    ->orWhere('phone', 'like', $query . '%')
                    ->orWhere('gstin', 'like', $query . '%')
                    ->orWhere('reg_no', 'like', $query . '%');
            });
        }

        $rows = $builder->orderBy('name')->limit($limit)->get();

        return $this->timed([
            'success' => true,
            'parties' => $rows,
        ], $started);
    }

    public function salespeople(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $counterId = RequestTenant::counterId($request);
        $query = trim((string) $request->query('query', ''));
        $limit = $this->limit($request);

        if ($requested = $request->query('counter_id')) {
            $counter = Counter::where('store_id', $storeId)->find((int) $requested);

            if (!$counter) {
                return response()->json([
                    'success' => false,
                    'error' => 'COUNTER_NOT_FOUND',
                    'message' => 'That counter does not belong to this store.',
                ], 422);
            }

            $counterId = (int) $counter->id;
        }

        $started = hrtime(true);

        $builder = Salesperson::ofStore($storeId)->selectable();

        if ($query !== '') {
            $builder->where(function ($q) use ($query) {
                $q->where('name', 'like', $query . '%')
                    ->orWhere('code', 'like', $query . '%')
                    ->orWhere('phone', 'like', $query . '%');
            });
        }

        $people = $builder->orderBy('name')
            ->get()
            ->filter(fn (Salesperson $person) => $person->mayBeSelectedAt($counterId))
            ->take($limit)
            ->values();

        $keepsPharmacists = PharmacistRule::shows(Store::find($storeId));

        return $this->timed([
            'success' => true,
            'salespeople' => $people->map(function (Salesperson $person) use ($keepsPharmacists): array {
                $row = [
                    'id' => (int) $person->id,
                    'name' => $person->name,
                    'code' => $person->code,
                    'phone' => $person->phone,
                    'has_pin' => $person->has_pin,
                    'counter_ids' => $person->counter_ids,
                    'updated_at' => $person->updated_at?->toIso8601String(),
                ];

                if (!$keepsPharmacists) {
                    return $row;
                }

                $refusal = PharmacistRule::refusal($person);

                return array_merge($row, [
                    'is_pharmacist' => (bool) $person->is_pharmacist,
                    'reg_no' => $person->reg_no,
                    'registration_valid' => $refusal === null,
                    'registration_refusal' => $refusal,
                ]);
            }),
            'salesperson_on_bill' => SalespersonBillRule::mode($storeId),
            'salesperson_required' => SalespersonBillRule::enforced($storeId),
        ], $started);
    }

    private function limit(Request $request): int
    {
        $limit = (int) $request->query('limit', self::DEFAULT_LIMIT);

        return max(1, min($limit, self::MAX_LIMIT));
    }

    private function timed(array $body, int $started): JsonResponse
    {
        $ms = round((hrtime(true) - $started) / 1_000_000, 2);

        return response()
            ->json($body + ['took_ms' => $ms])
            ->header('X-Search-Time-Ms', (string) $ms)
            ->header('Server-Timing', 'search;dur=' . $ms);
    }
}
