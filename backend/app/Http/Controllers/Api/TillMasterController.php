<?php

namespace App\Http\Controllers\Api;

use App\Http\Middleware\AuthenticateCounterProfile;
use App\Models\MasterLookup;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Services\Counter\CounterProfilePolicy;
use App\Services\Masters\ChargeHeadDefaultsService;
use App\Services\Masters\UnitDefaultsService;
use App\Services\Parties\PartyStatementService;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * T3.1 / ONL-013 — the counter's master read model.
 *
 * The till used to answer "what units does this store have?" out of its own
 * database, so a master edited anywhere else reached a counter only at the next
 * pull. These doors answer instead, for the store the counter's token belongs to
 * and never for one named in the query string. The same rows are read by
 * `/api/search/*` on a keystroke and by the master screens on a page, so both
 * report how long the read took (ADR 0004).
 *
 * The lookup writes are the panel's rules — the charge-head enums, the drug
 * schedule list, the guard that will not delete a unit a product still uses —
 * reached by a till instead of by a panel session. Delegating rather than
 * re-implementing them is the point: two copies of a validation rule drift.
 */
class TillMasterController
{
    private const DEFAULT_PAGE_SIZE = 1000;

    private const MAX_PAGE_SIZE = 2000;

    /** Rows of one kind a delta may carry before the till is told to read everything again. */
    private const MAX_CHANGED_ROWS = 5000;

    /**
     * How far behind the cursor a delta looks. `updated_at` is stamped when a row is
     * written and the row is seen only when its transaction commits, so a strict
     * "newer than" would step over a save that was still open at the last ask.
     */
    private const CHANGE_OVERLAP_SECONDS = 120;

    public function products(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        [$term, $page, $perPage] = $this->window($request);
        $barcode = trim((string) $request->query('barcode', ''));

        $started = hrtime(true);

        $builder = Product::where('store_id', $storeId);
        // The counter's type-ahead stays a prefix; the masters screen asks for `match=contains`.
        if ($request->query('match') === 'contains') {
            $this->contains($builder, $term);
        } else {
            $this->prefix($builder, $term, ['barcode', 'name', 'generic_name', 'print_name']);
        }
        $this->barcode($builder, $barcode);

        $total = (clone $builder)->count();
        // A short type-ahead answer must not lose the names that start with the term to ones that merely hold it.
        if ($term !== '' && $request->query('match') === 'contains') {
            $builder->orderByRaw('case when name like ? then 0 else 1 end', [$term . '%']);
        }

        $rows = $builder
            // The counter needs to know there is stock to sell without loading every batch.
            ->withCount(['batches as batches_in_stock' => fn ($q) => $q->where('stock_qty', '>', 0)])
            ->orderBy('name')
            // Same-named products must not repeat or go missing between pages.
            ->orderBy('id')
            ->forPage($page, $perPage)
            ->get();

        return $this->answer('products', $rows, $total, $page, $perPage, $started);
    }

    /**
     * What a till holding its own copy of products, batches and parties needs to
     * bring it up to date. Without `since` it answers only the cursor and counts:
     * the till takes them first and then reads the lists whole.
     *
     * Deletions are not listed. Rows are removed by cascades and bulk queries that
     * no model event sees, so the answer carries how many rows the store holds; a
     * till holding more asks for the `ids` of that kind and drops the rest.
     */
    public function changes(Request $request, CounterProfilePolicy $policy): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $started = hrtime(true);
        // Read before the rows, so a write landing meanwhile is asked for again.
        $cursor = now()->getTimestamp();

        $sets = [
            'product' => fn () => Product::where('store_id', $storeId),
            'batch' => fn () => ProductBatch::where('store_id', $storeId),
            'party' => fn () => $this->storeParties($storeId),
        ];
        // The directory answers to its own permission, here as at its list door.
        $profile = AuthenticateCounterProfile::profile($request);
        if ($profile !== null && !($policy->decide($profile, 'customer.view')['allowed'] ?? false)) {
            $sets['party'] = fn () => Party::query()->whereRaw('1 = 0');
        }

        $counts = array_map(fn ($set) => $set()->count(), $sets);
        $answer = [
            'success' => true, 'store_id' => $storeId, 'cursor' => $cursor,
            'full' => false, 'counts' => $counts,
            // Units, charge heads and the like are few: the till re-reads a list when this moves.
            'lookups_version' => MasterLookup::where('store_id', $storeId)->count()
                .':'.MasterLookup::where('store_id', $storeId)->max('updated_at'),
        ];

        $wanted = array_intersect(explode(',', (string) $request->query('ids', '')), array_keys($sets));
        if ($wanted !== []) {
            foreach ($wanted as $kind) {
                $answer['ids'][$kind] = $sets[$kind]()->pluck('id');
            }

            return response()->json($answer);
        }

        $since = (int) $request->query('since', 0);
        if ($since <= 0) {
            return response()->json($answer);
        }
        // A cursor from the future is another server's, or a restored one's.
        if ($since > $cursor) {
            return response()->json(['full' => true] + $answer);
        }

        $from = now()->setTimestamp($since - self::CHANGE_OVERLAP_SECONDS);
        $limit = self::MAX_CHANGED_ROWS + 1;

        $batches = $sets['batch']()->where('updated_at', '>=', $from)->limit($limit)->get();
        $parties = $sets['party']()->where('updated_at', '>=', $from)->limit($limit)->get();
        // A batch moving changes its product's `batches_in_stock`, so that row travels too.
        $products = $sets['product']()
            ->where(fn ($q) => $q->where('updated_at', '>=', $from)
                ->orWhereIn('id', $batches->pluck('product_id')->unique()->values()))
            ->withCount(['batches as batches_in_stock' => fn ($q) => $q->where('stock_qty', '>', 0)])
            ->limit($limit)
            ->get();

        if (max($products->count(), $batches->count(), $parties->count()) > self::MAX_CHANGED_ROWS) {
            return response()->json(['full' => true] + $answer);
        }

        $ms = round((hrtime(true) - $started) / 1_000_000, 2);

        return response()->json($answer + [
            'products' => $products,
            'batches' => $batches,
            'parties' => $parties,
            'took_ms' => $ms,
        ])->header('X-Search-Time-Ms', (string) $ms);
    }

    /** The parties a till of this store lists: no doctors or patients unless it sells medicines. */
    private function storeParties(int $storeId)
    {
        $builder = Party::where('store_id', $storeId);
        $store = Store::find($storeId);
        if ($store && $store->store_type !== 'pharmacy') {
            $builder->whereNotIn('type', ['doctor', 'patient']);
        }

        return $builder;
    }

    public function parties(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        [$term, $page, $perPage] = $this->window($request);
        $type = trim((string) $request->query('type', ''));

        $started = hrtime(true);

        $builder = $type !== ''
            ? Party::where('store_id', $storeId)->where('type', $type)
            : $this->storeParties($storeId);
        $this->prefix($builder, $term, ['name', 'phone', 'gstin', 'reg_no']);

        // An empty customer box opens on the customers this store bills most. The
        // till no longer keeps invoices to rank them by, so the count is the
        // server's (T3.1) and travels with the rows the screen prints.
        $frequent = strtolower(trim((string) $request->query('sort', ''))) === 'frequent';
        if ($frequent) {
            // Named for the client: the screen shows "bought 3 times", not the
            // relation's plural.
            $builder->withCount('invoices as invoice_count');
        }

        $total = (clone $builder)->count();
        $rows = $frequent
            ? $builder->orderByDesc('invoice_count')->orderBy('name')->orderBy('id')->forPage($page, $perPage)->get()
            : $builder->orderBy('name')->orderBy('id')->forPage($page, $perPage)->get();

        return $this->answer('parties', $rows, $total, $page, $perPage, $started);
    }

    /**
     * The panel's party rules — the pharmacy-only clinical types, the GSTIN/state
     * check, the deactivate-instead-of-delete when bills name the party — reached by
     * a till. The store comes from `bound()`, so a counter cannot file a party into
     * another branch's directory.
     */
    public function storeParty(Request $request, AdminMasterController $masters): JsonResponse
    {
        return $masters->storeParty($this->bound($request));
    }

    public function updateParty(Request $request, string $id, AdminMasterController $masters): JsonResponse
    {
        return $masters->updateParty($this->bound($request), $id);
    }

    public function deleteParty(Request $request, string $id, AdminMasterController $masters): JsonResponse
    {
        return $masters->deleteParty($this->bound($request), $id);
    }

    /**
     * T3.3 / ONL-001 — one party's statement, from the store's own book.
     *
     * The till used to assemble this from its copies of the bills, receipts and purchases, so each
     * counter printed the part of the account it happened to hold and ran its own balance. The party
     * is named by the key the till's directory holds — the store's id or the external key — and a
     * party of another branch has no ledger here.
     */
    public function partyLedger(Request $request, string $id, PartyStatementService $statements): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);

        $party = ctype_digit($id)
            ? Party::where('store_id', $storeId)->where('id', (int) $id)->first()
            : Party::where('store_id', $storeId)->where('external_id', $id)->first();

        if (!$party) {
            return response()->json([
                'success' => false,
                'error' => 'PARTY_NOT_FOUND',
                'message' => "This store has no party \"{$id}\" to keep a ledger for.",
            ], 404);
        }

        $statement = $statements->statement($party);

        return response()->json([
            'success' => true,
            'party' => [
                'id' => (int) $party->id,
                'external_id' => $party->external_id,
                'name' => $party->name,
                'type' => $party->type,
                'phone' => $party->phone,
                'gstin' => $party->gstin,
                'opening_balance' => $statement['opening_balance'],
                'current_balance' => round((float) $party->current_balance, 2),
                // The counter's ageing and statement screens show the party's own credit period,
                // which the panel keeps in `meta` — unset stays unset rather than defaulting here.
                'credit_period_days' => isset($party->meta['credit_period_days'])
                    ? (int) $party->meta['credit_period_days']
                    : null,
            ],
            'opening_balance' => $statement['opening_balance'],
            'closing_balance' => $statement['closing_balance'],
            'rows' => $statement['rows'],
        ]);
    }

    public function batches(Request $request): JsonResponse
    {        $storeId = RequestTenant::requireStoreId($request);
        [$term, $page, $perPage] = $this->window($request);
        $productId = $request->query('product_id');

        $started = hrtime(true);

        $builder = ProductBatch::where('store_id', $storeId);
        if ($productId !== null && $productId !== '') {
            $builder->where('product_id', (int) $productId);
        }
        // The batch register searches the middle of a number too; a scan-style read stays a prefix.
        if ($request->query('match') === 'contains' && $term !== '') {
            $builder->where('batch_no', 'like', "%{$term}%");
        } else {
            $this->prefix($builder, $term, ['batch_no']);
        }

        $total = (clone $builder)->count();
        $rows = $builder->orderBy('expiry_date')->orderBy('id')->forPage($page, $perPage)->get();
        // A page on screen names its products without the till holding the catalogue.
        if ($request->boolean('names')) {
            $products = Product::where('store_id', $storeId)->whereIn('id', $rows->pluck('product_id'))
                ->get(['id', 'name', 'units_per_pack'])->keyBy('id');
            $rows->each(function ($row) use ($products) {
                $row->setAttribute('product_name', $products[$row->product_id]->name ?? null);
                $row->setAttribute('product_units_per_pack', $products[$row->product_id]->units_per_pack ?? null);
            });
        }

        return $this->answer('batches', $rows, $total, $page, $perPage, $started);
    }

    /**
     * The people this counter may put on a bill. Delegated to the eligible door
     * rather than read off the table: that one carries the pharmacist judgement a
     * restricted drug needs, applies the counter's own list, and never names a PIN.
     */
    public function salespeople(Request $request, SalespersonController $people): JsonResponse
    {
        $started = hrtime(true);
        [$term, $page, $perPage] = $this->window($request);

        $body = $people->eligible($request)->getData(true);
        $rows = $body['salespeople'] ?? [];

        if ($term !== '') {
            $rows = array_values(array_filter(
                $rows,
                fn ($row) => $this->beginsWith((array) $row, $term, ['name', 'code', 'phone'])
            ));
        }

        $total = count($rows);
        $slice = array_slice($rows, ($page - 1) * $perPage, $perPage);

        return $this->answer('salespeople', $slice, $total, $page, $perPage, $started, [
            'salesperson_on_bill' => $body['salesperson_on_bill'] ?? null,
            'salesperson_required' => $body['salesperson_required'] ?? null,
        ]);
    }

    /**
     * Units, charge heads and drug schedules. An empty unit or charge-head set is
     * seeded by the panel's own service, so a new store's counter can bill on its
     * first start. The panel's answer is re-labelled for the till's read model
     * (`{data: …}` / a paginator → `lookups` with a timing) so every masters door
     * speaks the same shape; the rules behind it stay the panel's.
     */
    public function lookups(Request $request, AdminMasterController $masters): JsonResponse
    {
        $started = hrtime(true);
        [$term, $page, $perPage] = $this->window($request);

        $body = $masters->lookups($this->bound($request))->getData(true);
        $rows = $body['data'] ?? [];

        return $this->answer('lookups', $rows, (int) ($body['total'] ?? count($rows)), $page, $perPage, $started);
    }

    /**
     * Who still uses this unit / charge head, and what could take it over — the
     * same lists the delete guard answers with, read without attempting a delete.
     * A till that cannot see them can only learn the hard way, and a screen that
     * learns by failing offers no replacement to pick.
     */
    public function lookupReferences(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $lookup = MasterLookup::where('store_id', $storeId)->findOrFail($id);

        [$references, $candidates] = match ($lookup->type) {
            'unit' => [
                app(UnitDefaultsService::class)->referencingProducts($storeId, $lookup),
                app(UnitDefaultsService::class)->candidateUnits($storeId, $lookup),
            ],
            'charge_head' => [
                app(ChargeHeadDefaultsService::class)->referencingCharges($storeId, $lookup),
                app(ChargeHeadDefaultsService::class)->candidateHeads($storeId, $lookup),
            ],
            default => [[], []],
        };

        return response()->json([
            'success' => true,
            'type' => $lookup->type,
            'references' => $references,
            'candidates' => $candidates,
        ]);
    }

    public function storeLookup(Request $request, AdminMasterController $masters): JsonResponse
    {
        return $masters->storeLookup($this->bound($request));
    }

    public function updateLookup(Request $request, string $id, AdminMasterController $masters): JsonResponse
    {
        return $masters->updateLookup($this->bound($request), $id);
    }

    public function deleteLookup(Request $request, string $id, AdminMasterController $masters): JsonResponse
    {
        return $masters->deleteLookup($this->bound($request), $id);
    }

    public function resetUnits(Request $request, AdminMasterController $masters): JsonResponse
    {
        return $masters->resetUnits($this->bound($request));
    }

    public function resetChargeHeads(Request $request, AdminMasterController $masters): JsonResponse
    {
        return $masters->resetChargeHeads($this->bound($request));
    }

    /**
     * The panel's doors take the store from the panel session. A counter has one,
     * so it is written into the request here — from the token, never from what the
     * counter typed — and the panel's rules then apply unchanged.
     */
    private function bound(Request $request): Request
    {
        $storeId = RequestTenant::requireStoreId($request);

        $request->merge(['store_id' => $storeId, 'active_store_id' => $storeId]);
        $request->attributes->set('active_store_id', $storeId);

        return $request;
    }

    /**
     * A scanner hands over the whole code, and a code can live in the product's
     * extra-barcode list as happily as in its main one. Both are matched exactly —
     * a prefix here would sell the wrong packet.
     */
    private function barcode($builder, string $code): void
    {
        if ($code === '') {
            return;
        }

        $builder->where(function ($q) use ($code) {
            $q->where('barcode', $code)
              ->orWhereJsonContains('secondary_barcodes', $code)
              ->orWhereJsonContains('secondary_barcodes', (int) $code);
        });
    }

    /**
     * A term anywhere in what names a product. Extra barcodes are a JSON list, so
     * they are only searched for digits, which cannot match its key names.
     */
    private function contains($builder, string $term): void
    {
        if ($term === '') {
            return;
        }

        $builder->where(function ($q) use ($term) {
            foreach (['name', 'generic_name', 'print_name', 'barcode', 'hsn_sac_code'] as $column) {
                $q->orWhere($column, 'like', "%{$term}%");
            }
            if (ctype_digit($term)) {
                $q->orWhere('secondary_barcodes', 'like', "%{$term}%");
            }
        });
    }

    /**
     * @param  string[]  $columns
     */
    private function prefix($builder, string $term, array $columns): void
    {
        if ($term === '') {
            return;
        }

        $builder->where(function ($q) use ($term, $columns) {
            foreach ($columns as $column) {
                $q->orWhere($column, 'like', $term . '%');
            }
        });
    }

    /**
     * @return array{0: string, 1: int, 2: int}
     */
    private function window(Request $request): array
    {
        $term = trim((string) $request->query('q', ''));
        $page = max(1, (int) $request->query('page', 1));
        $asked = $request->query('page_size') ?? $request->query('limit');
        $perPage = (int) ($asked ?: self::DEFAULT_PAGE_SIZE);

        return [$term, $page, min(max(1, $perPage), self::MAX_PAGE_SIZE)];
    }

    /**
     * @param  array<string,mixed>  $extra
     */
    private function answer(
        string $key,
        iterable $rows,
        int $total,
        int $page,
        int $perPage,
        int $startedIn,
        array $extra = [],
    ): JsonResponse {
        $ms = round((hrtime(true) - $startedIn) / 1_000_000, 2);

        return response()->json(array_merge([
            'success' => true,
            $key => $rows,
            'total_count' => $total,
            'page' => $page,
            'page_size' => $perPage,
            'took_ms' => $ms,
        ], array_filter($extra, fn ($value) => $value !== null)))
            ->header('X-Search-Time-Ms', (string) $ms);
    }

    /**
     * A prefix over the fields a cashier types, the same way SQL `like 'term%'`
     * narrows the table reads.
     *
     * @param  array<string,mixed>  $row
     * @param  string[]  $columns
     */
    private function beginsWith(array $row, string $term, array $columns): bool
    {
        $needle = mb_strtolower($term);

        foreach ($columns as $column) {
            $value = mb_strtolower(trim((string) ($row[$column] ?? '')));
            if ($value !== '' && str_starts_with($value, $needle)) {
                return true;
            }
        }

        return false;
    }
}
