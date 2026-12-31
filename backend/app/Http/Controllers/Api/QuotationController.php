<?php

namespace App\Http\Controllers\Api;

use App\Models\AuditLog;
use App\Models\Invoice;
use App\Models\Party;
use App\Models\Store;
use App\Services\Quotations\QuotationWriter;
use App\Services\Tax\PlaceOfSupply;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * T2.5 — the counter's quotation door. A till that needs a quote no longer
 * pushes it through the offline queue: it asks here, the server draws the
 * number, and the till caches the row it gets back.
 */
class QuotationController
{
    public function __construct(private QuotationWriter $writer) {}

    public function store(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);

        $validated = $request->validate($this->rules(create: true));

        $externalId = trim((string) ($validated['external_id'] ?? ''));
        if ($externalId !== '') {
            $replay = Invoice::where('store_id', $storeId)
                ->where('module_key', 'quotation')
                ->where('external_id', $externalId)
                ->with('items')
                ->first();
            if ($replay) {
                return response()->json([
                    'success' => true,
                    'is_idempotent_replay' => true,
                    'quotation' => $replay,
                ], 200);
            }
        }

        $store = Store::find($storeId);
        $validated = $this->stampPartyFacts($validated, $storeId, $store);

        try {
            $quotation = $this->writer->save(
                $validated,
                $storeId,
                $store,
                null,
                $request->user()?->id,
                [
                    'external_id' => $externalId !== '' ? $externalId : null,
                    'counter_id' => RequestTenant::counterId($request),
                ]
            );
        } catch (\Throwable $e) {
            return response()->json(['message' => 'Failed to save quotation: ' . $e->getMessage()], 500);
        }

        $request->attributes->set('written_document', [
            'document_table' => 'invoices',
            'document_id' => (int) $quotation->id,
            'document_number' => (string) $quotation->invoice_number,
        ]);

        return response()->json([
            'success' => true,
            'quotation' => $quotation->fresh()->load('items', 'customer:id,name,phone,gstin'),
        ], 201);
    }

    public function update(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $quotation = $this->findQuotation($storeId, $id);

        if ($quotation->status !== 'draft' && $quotation->status !== 'issued') {
            return response()->json(['message' => "A {$quotation->status} quotation cannot be edited."], 422);
        }

        $validated = $request->validate($this->rules(create: false));
        $store = Store::find($storeId);
        $validated = $this->stampPartyFacts($validated, $storeId, $store);

        try {
            $quotation = $this->writer->save(
                $validated,
                $storeId,
                $store,
                $quotation,
                $request->user()?->id
            );
        } catch (\Throwable $e) {
            return response()->json(['message' => 'Failed to save quotation: ' . $e->getMessage()], 500);
        }

        $request->attributes->set('written_document', [
            'document_table' => 'invoices',
            'document_id' => (int) $quotation->id,
            'document_number' => (string) $quotation->invoice_number,
        ]);

        return response()->json([
            'success' => true,
            'quotation' => $quotation->fresh()->load('items', 'customer:id,name,phone,gstin'),
        ]);
    }

    /**
     * The till bills the quotation through the invoice door and then marks it
     * converted. Unlike the admin panel, this door never creates the invoice:
     * a second creation would bill the goods twice.
     */
    public function convert(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $quotation = $this->findQuotation($storeId, $id);

        if ($quotation->status === 'converted') {
            return response()->json(['success' => true, 'quotation' => $quotation]);
        }

        if ($quotation->status !== 'draft' && $quotation->status !== 'issued') {
            return response()->json(['message' => "A {$quotation->status} quotation cannot be converted."], 422);
        }

        $previousStatus = $quotation->status;

        $quotation->update([
            'status' => 'converted',
            'version' => (int) $quotation->version + 1,
        ]);

        AuditLog::log(
            'convert_quotation',
            'Invoice',
            (string) $quotation->id,
            ['status' => $previousStatus],
            ['status' => 'converted'],
            $storeId,
            $request->user()?->id
        );

        $request->attributes->set('written_document', [
            'document_table' => 'invoices',
            'document_id' => (int) $quotation->id,
            'document_number' => (string) $quotation->invoice_number,
        ]);

        return response()->json(['success' => true, 'quotation' => $quotation->fresh()]);
    }

    private function findQuotation(int $storeId, string $id): Invoice
    {
        $quotation = Invoice::where('store_id', $storeId)
            ->where('module_key', 'quotation')
            ->where(function ($q) use ($id) {
                $q->where('id', $id)->orWhere('external_id', $id);
            })
            ->first();

        abort_if($quotation === null, 404, 'Quotation not found in this store.');

        return $quotation;
    }

    /** A till names its customer by row id or by the id it stores locally. */
    private function resolveCustomerId(int $storeId, mixed $customerId): ?int
    {
        if ($customerId === null || $customerId === '') {
            return null;
        }

        $party = Party::where('store_id', $storeId)
            ->where(function ($q) use ($customerId) {
                if (is_numeric($customerId)) {
                    $q->where('id', (int) $customerId);
                } else {
                    $q->where('external_id', (string) $customerId);
                }
            })
            ->first();

        return $party?->id;
    }

    /**
     * TAX-03 / ONL-001: the party's own details and the place of supply come from the
     * server's masters, not from what the till believes about the customer.
     */
    private function stampPartyFacts(array $validated, int $storeId, ?Store $store): array
    {
        $customerId = $this->resolveCustomerId($storeId, $validated['customer_id'] ?? null);
        $party = $customerId ? Party::find($customerId) : null;

        $validated['customer_id'] = $customerId;
        $validated['customer_name'] = $party?->name ?? ($validated['customer_name'] ?? 'Walk-in Customer');
        $validated['customer_gstin'] = $party?->gstin ?? ($validated['customer_gstin'] ?? null);
        $validated['customer_phone'] = $party?->phone ?? ($validated['customer_phone'] ?? null);
        $validated['place_of_supply'] = app(PlaceOfSupply::class)
            ->forDocument($store, $party, $validated['customer_gstin'])['label'];

        return $validated;
    }

    private function rules(bool $create): array
    {
        $rules = [
            'customer_id' => 'nullable',
            'customer_name' => 'nullable|string|max:190',
            'customer_phone' => 'nullable|string|max:30',
            'customer_gstin' => 'nullable|string|max:20',
            'place_of_supply' => 'nullable|string|max:60',
            'invoice_date' => 'required|date',
            'valid_until' => 'nullable|date',
            'status' => 'nullable|in:draft,issued',
            'tax_mode' => 'nullable|in:inclusive,exclusive',
            'bill_discount_amount' => 'nullable|numeric|min:0',
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'nullable',
            'items.*.product_name' => 'required|string|max:190',
            'items.*.hsn_code' => 'nullable|string|max:20',
            'items.*.batch_no' => 'nullable|string|max:50',
            'items.*.expiry_date' => 'nullable|string|max:30',
            'items.*.qty' => 'required|numeric|min:0.01',
            'items.*.loose_qty' => 'nullable|numeric|min:0',
            'items.*.units_per_pack' => 'nullable|integer|min:1',
            'items.*.unit_price' => 'required|numeric|min:0',
            'items.*.discount_percent' => 'nullable|numeric|min:0|max:100',
            'items.*.discount_amount' => 'nullable|numeric|min:0',
            'items.*.gst_percent' => 'nullable|numeric|min:0|max:50',
        ];

        if ($create) {
            $rules['external_id'] = 'nullable|string|max:100';
        }

        return $rules;
    }
}
