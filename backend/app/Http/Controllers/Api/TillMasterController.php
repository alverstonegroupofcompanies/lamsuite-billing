<?php

namespace App\Http\Controllers\Api;

use App\Models\MasterLookup;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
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

    public function parties(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        [$term, $page, $perPage] = $this->window($request);
        $type = trim((string) $request->query('type', ''));

        $started = hrtime(true);

        $builder = Party::where('store_id', $storeId);
        if ($type !== '') {
            $builder->where('type', $type);
        } else {
            // A store that sells no medicines has no doctors and no patients either.
            $store = Store::find($storeId);
            if ($store && $store->store_type !== 'pharmacy') {
                $builder->whereNotIn('type', ['doctor', 'patient']);
            }
        }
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
        $this->prefix($builder, $term, ['batch_no']);

        $total = (clone $builder)->count();
        $rows = $builder->orderBy('expiry_date')->orderBy('id')->forPage($page, $perPage)->get();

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
