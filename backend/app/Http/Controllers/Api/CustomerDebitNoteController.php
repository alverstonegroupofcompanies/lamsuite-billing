<?php

namespace App\Http\Controllers\Api;

use App\Models\CustomerDebitNote;
use App\Models\Invoice;
use App\Models\Party;
use App\Models\Store;
use App\Services\Tax\StoreTaxPolicy;
use App\Services\Tax\PlaceOfSupply;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * ONL-001 — the B2B customer debit note register is written on the server.
 * The till receives the customer's note, decides line by line, issues credit
 * notes through the sales-return door, and records the verdict here.
 *
 * The note's header columns answer list filters; allocations, verdicts and the
 * audit trail ride in `payload`, which the till mirrors back for display.
 */
class CustomerDebitNoteController
{
    private const LOCKED_STATUSES = ['credit_note_issued', 'settled', 'cancelled'];

    /** What an allocation keeps besides its quantities. */
    private const ALLOCATION_FIELDS = [
        'invoice_id', 'invoice_number', 'invoice_date', 'invoice_item_id',
        'product_id', 'product_name', 'batch_id', 'batch_no', 'expiry_date',
        'unit_price', 'discount_percent', 'discount_amount', 'gst_percent', 'cess_percent',
        'cgst_amount', 'sgst_amount', 'igst_amount', 'taxable_amount',
        'condition', 'reason', 'status', 'is_auto_suggested', 'suggestion_method',
        'sec_34_warning', 'period_locked',
        // How the bill priced the line, so a changed quantity can be priced the same way.
        'rate_basis', 'is_tax_inclusive', 'is_inter_state', 'place_of_supply',
    ];

    private const STATUSES = [
        'received', 'under_verification', 'approved', 'partially_approved',
        'disputed', 'rejected', 'credit_note_issued', 'settled', 'cancelled',
    ];

    public function index(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $query = CustomerDebitNote::where('store_id', $storeId);

        $status = trim((string) $request->query('status', ''));
        if ($status !== '' && $status !== 'all') {
            $query->where('status', $status);
        }

        // The till names a party by the key it holds, the same way it registers a note, so the list
        // filter resolves that key before it compares — and a key this store has no party for shows
        // an empty register rather than somebody else's notes.
        $customerId = trim((string) $request->query('customer_id', ''));
        if ($customerId !== '' && strtolower($customerId) !== 'all') {
            $query->where('customer_id', $this->resolveCustomerId($storeId, $customerId) ?? 0);
        }

        if ($search = trim((string) $request->query('search', ''))) {
            $query->where(function ($q) use ($search) {
                $q->where('debit_note_number', 'like', "%{$search}%")
                    ->orWhere('customer_name', 'like', "%{$search}%");
            });
        }

        $notes = $query->orderByDesc('id')->limit(500)->get();

        return response()->json([
            'success' => true,
            'debit_notes' => $notes->map(fn (CustomerDebitNote $note) => $this->toRecord($note))->values(),
        ]);
    }

    public function show(Request $request, string $id): JsonResponse
    {
        // T3.3: the register is capped at the store's newest 500, so a screen that has to reopen one
        // note — to edit, approve, issue or settle it — asks for that note by itself.
        $storeId = RequestTenant::requireStoreId($request);

        return response()->json([
            'success' => true,
            'debit_note' => $this->toRecord($this->findNote($storeId, $id)),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $validated = $request->validate($this->rules());

        $externalId = trim((string) ($validated['external_id'] ?? ''));
        if ($externalId !== '') {
            $replay = CustomerDebitNote::where('store_id', $storeId)
                ->where('external_id', $externalId)
                ->first();
            if ($replay) {
                return response()->json([
                    'success' => true,
                    'is_idempotent_replay' => true,
                    'debit_note' => $this->toRecord($replay),
                ], 200);
            }
        }

        $customerId = $this->resolveCustomerId($storeId, $validated['customer_id'] ?? null);
        $customer = $customerId ? Party::find($customerId) : null;
        $store = Store::find($storeId);

        $number = trim((string) $validated['debit_note_number']);
        $duplicate = CustomerDebitNote::where('store_id', $storeId)
            ->where('debit_note_number', $number)
            ->where('status', '!=', 'cancelled')
            ->when(
                $customerId !== null,
                fn ($q) => $q->where('customer_id', $customerId),
                fn ($q) => $q->whereNull('customer_id')->where('customer_name', $validated['customer_name'] ?? '')
            )
            ->exists();

        if ($duplicate) {
            return response()->json([
                'success' => false,
                'error' => 'DUPLICATE_DEBIT_NOTE',
                'message' => "Debit Note #{$number} is already registered for this customer.",
            ], 422);
        }

        $computed = $this->compute($validated, $storeId);
        $customerAmount = round((float) ($validated['customer_dn_amount'] ?? 0), 2);
        $knownGstin = $customer?->gstin ?? ($validated['customer_gstin'] ?? null);
        $now = now();

        $note = CustomerDebitNote::create([
            'store_id' => $storeId,
            'external_id' => $externalId !== '' ? $externalId : null,
            'debit_note_number' => $number,
            'debit_note_date' => $validated['debit_note_date'],
            'received_date' => $validated['received_date'] ?? $now->toDateString(),
            'customer_id' => $customerId,
            'customer_name' => $customer?->name ?? ($validated['customer_name'] ?? 'B2B Customer'),
            'customer_gstin' => $knownGstin,
            'customer_phone' => $customer?->phone ?? ($validated['customer_phone'] ?? null),
            // TAX-03: the place of supply follows the buyer as the server knows her,
            // not whatever the till happened to state.
            'place_of_supply' => app(PlaceOfSupply::class)->forDocument($store, $customer, $knownGstin)['label'],
            'customer_dn_amount' => $customerAmount,
            'our_calculated_amount' => $computed['our_total'],
            'variance' => round($customerAmount - $computed['our_total'], 2),
            'credit_note_option' => $validated['credit_note_option'] ?? 'B',
            'status' => 'received',
            'created_by' => $request->user()?->id,
            'payload' => [
                'lines' => $computed['lines'],
                'credit_notes_issued' => [],
                'attachment_uri' => $validated['attachment_uri'] ?? null,
                'attachment_name' => $validated['attachment_name'] ?? null,
                'notes' => $validated['notes'] ?? null,
                'audit_log' => [[
                    'timestamp' => $now->getTimestampMs(),
                    'action' => 'DEBIT_NOTE_RECEIVED',
                    'user' => $this->actor($request),
                    'details' => 'Debit Note #' . $number . ' registered. Customer Amt: ' . $customerAmount
                        . ', Our Calc: ' . $computed['our_total']
                        . ', Variance: ' . round($customerAmount - $computed['our_total'], 2),
                ]],
            ],
        ]);

        $request->attributes->set('written_document', [
            'document_table' => 'customer_debit_notes',
            'document_id' => (int) $note->id,
            'document_number' => (string) $note->debit_note_number,
        ]);

        return response()->json(['success' => true, 'debit_note' => $this->toRecord($note->fresh())], 201);
    }

    public function update(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $note = $this->findNote($storeId, $id);
        $validated = $request->validate($this->rules(create: false));

        // An issued note is closed to re-editing, but the money still has to be settled
        // against it, so only the settlement and cancellation transitions get through.
        $nextStatus = $validated['status'] ?? $note->status;
        $closing = in_array($nextStatus, ['settled', 'cancelled'], true) && $nextStatus !== $note->status;

        if (in_array($note->status, self::LOCKED_STATUSES, true) && !$closing) {
            return response()->json([
                'success' => false,
                'error' => 'DEBIT_NOTE_LOCKED',
                'message' => "Cannot modify debit note with status \"{$note->status}\".",
            ], 422);
        }

        $computed = $this->compute($validated, $storeId);

        $payload = (array) ($note->payload ?? []);
        $payload['lines'] = $computed['lines'];
        $payload['notes'] = $validated['notes'] ?? ($payload['notes'] ?? null);
        $payload['attachment_uri'] = $validated['attachment_uri'] ?? ($payload['attachment_uri'] ?? null);
        $payload['attachment_name'] = $validated['attachment_name'] ?? ($payload['attachment_name'] ?? null);
        if (array_key_exists('settlement', $validated)) {
            $payload['settlement'] = $validated['settlement'];
        }
        if (array_key_exists('credit_notes_issued', $validated)) {
            $payload['credit_notes_issued'] = array_values($validated['credit_notes_issued'] ?? []);
        }
        if (array_key_exists('approval_notes', $validated)) {
            $payload['approval_notes'] = $validated['approval_notes'];
            $payload['approved_by'] = $this->actor($request);
            $payload['approved_at'] = now()->getTimestampMs();
        }

        $status = $nextStatus;
        $customerAmount = array_key_exists('customer_dn_amount', $validated)
            ? round((float) $validated['customer_dn_amount'], 2)
            : (float) $note->customer_dn_amount;

        $action = 'DEBIT_NOTE_UPDATED';
        if ($status === 'settled') {
            $action = 'DEBIT_NOTE_SETTLED';
        } elseif ($status === 'credit_note_issued') {
            $action = 'CREDIT_NOTES_ISSUED';
        } elseif ($status !== $note->status) {
            $action = 'STATUS_' . strtoupper($status);
        }

        $audit = (array) ($payload['audit_log'] ?? []);
        $audit[] = [
            'timestamp' => now()->getTimestampMs(),
            'action' => $action,
            'user' => $this->actor($request),
            'details' => "Debit note recorded as {$status}.",
        ];
        $payload['audit_log'] = $audit;

        $note->update([
            'debit_note_date' => $validated['debit_note_date'] ?? $note->debit_note_date,
            'received_date' => $validated['received_date'] ?? $note->received_date,
            'customer_dn_amount' => $customerAmount,
            'our_calculated_amount' => $computed['our_total'],
            'variance' => round($customerAmount - $computed['our_total'], 2),
            'credit_note_option' => $validated['credit_note_option'] ?? $note->credit_note_option,
            'status' => $status,
            'payload' => $payload,
        ]);

        $request->attributes->set('written_document', [
            'document_table' => 'customer_debit_notes',
            'document_id' => (int) $note->id,
            'document_number' => (string) $note->debit_note_number,
        ]);

        return response()->json(['success' => true, 'debit_note' => $this->toRecord($note->fresh())]);
    }

    private function findNote(int $storeId, string $id): CustomerDebitNote
    {
        $note = CustomerDebitNote::where('store_id', $storeId)
            ->where(function ($q) use ($id) {
                // T3.3: the number the cashier read on the printed note is a reference as good as
                // the row id, so one screen that only kept the number can still open its note.
                $q->where('id', $id)->orWhere('external_id', $id)->orWhere('debit_note_number', $id);
            })
            ->first();

        abort_if($note === null, 404, 'Debit note not found in this store.');

        return $note;
    }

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
     * The customer's line total is arithmetic; our side is the sum of the
     * allocations the till matched against real invoices. Both are recomputed
     * here so a tampered request cannot file a different verdict.
     */
    private function compute(array $validated, int $storeId): array
    {
        $invoiceNumbers = [];
        foreach ($validated['lines'] as $line) {
            foreach ((array) ($line['allocations'] ?? []) as $alloc) {
                $number = trim((string) ($alloc['invoice_number'] ?? ''));
                if ($number !== '') {
                    $invoiceNumbers[$number] = true;
                }
            }
        }

        if ($invoiceNumbers !== []) {
            $known = Invoice::where('store_id', $storeId)
                ->whereIn('invoice_number', array_keys($invoiceNumbers))
                ->pluck('invoice_number')
                ->all();
            $missing = array_diff(array_keys($invoiceNumbers), $known);
            if ($missing !== []) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    'lines' => 'The note names an invoice this store does not have: ' . implode(', ', $missing) . '.',
                ]);
            }
        }

        $lines = [];
        $ourTotal = 0.0;
        // A store whose rates include GST has it inside the customer's rate already.
        $inclusive = app(StoreTaxPolicy::class)->forStore($storeId)['tax_mode'] === 'inclusive';

        foreach ($validated['lines'] as $index => $line) {
            $qty = (float) $line['customer_qty'];
            $price = (float) $line['customer_unit_price'];
            $gst = (float) ($line['customer_gst_percent'] ?? 0);
            // Loose tablets are priced as their share of a pack.
            $loose = (float) ($line['customer_loose_qty'] ?? 0);
            $unitsPerPack = max(1, (int) ($line['units_per_pack'] ?? $line['allocations'][0]['units_per_pack'] ?? 1));
            if ($qty * $unitsPerPack + $loose <= 0) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    "lines.{$index}.customer_qty" => 'Line ' . ($index + 1) . ' has no quantity.',
                ]);
            }
            $taxable = round(($qty + $loose / $unitsPerPack) * $price, 2);
            $customerLineTotal = $inclusive ? $taxable : round($taxable + round($taxable * $gst / 100, 2), 2);

            $allocations = [];
            $allocatedQty = 0.0;
            $allocatedLoose = 0.0;
            $allocatedUnits = 0.0;
            $ourLineTotal = 0.0;
            foreach ((array) ($line['allocations'] ?? []) as $alloc) {
                $normalized = $this->normalizeAllocation($alloc, $index, count($allocations));
                $allocations[] = $normalized;
                $allocatedQty += (float) $normalized['return_qty'];
                $allocatedLoose += (float) $normalized['return_loose_qty'];
                // The bill's own pack size counts its tablets; one sent without it is in the line's.
                $allocatedUnits += $normalized['return_qty'] * (isset($alloc['units_per_pack']) ? $normalized['units_per_pack'] : $unitsPerPack)
                    + $normalized['return_loose_qty'];
                $ourLineTotal = round($ourLineTotal + (float) $normalized['total_amount'], 2);
            }

            $allocationStatus = 'unmatched';
            $customerUnits = $qty * $unitsPerPack + $loose;
            if ($allocations !== []) {
                if (abs($allocatedUnits - $customerUnits) < 0.005) {
                    $allocationStatus = 'full';
                } elseif ($allocatedUnits > $customerUnits) {
                    $allocationStatus = 'over';
                } elseif ($allocatedUnits > 0) {
                    $allocationStatus = 'partial';
                } else {
                    $allocationStatus = 'unallocated';
                }
            }

            $lines[] = [
                'id' => (string) ($line['id'] ?? ('dnl_' . ($index + 1))),
                'line_no' => $index + 1,
                'product_id' => $line['product_id'] ?? null,
                'product_name' => $line['product_name'],
                'hsn_code' => $line['hsn_code'] ?? null,
                'batch_no' => $line['batch_no'] ?? null,
                'expiry_date' => $line['expiry_date'] ?? null,
                'customer_qty' => $qty,
                'customer_loose_qty' => $loose,
                'units_per_pack' => $unitsPerPack,
                'customer_unit_price' => $price,
                'customer_gst_percent' => $gst,
                'customer_line_total' => $customerLineTotal,
                'allocations' => $allocations,
                'allocated_qty' => round($allocatedQty, 2),
                'allocated_loose_qty' => round($allocatedLoose, 2),
                'allocation_status' => $allocationStatus,
                'our_line_total' => $ourLineTotal,
                'line_variance' => round($customerLineTotal - $ourLineTotal, 2),
                'variance_action' => $line['variance_action'] ?? null,
                'variance_reason' => $line['variance_reason'] ?? null,
                'line_status' => $line['line_status'] ?? 'pending',
                'rejection_reason' => $line['rejection_reason'] ?? null,
            ];

            $ourTotal = round($ourTotal + $ourLineTotal, 2);
        }

        return ['lines' => $lines, 'our_total' => $ourTotal];
    }

    private function normalizeAllocation(array $alloc, int $lineIndex, int $allocIndex): array
    {
        $out = ['id' => (string) ($alloc['id'] ?? ('alloc_' . $lineIndex . '_' . $allocIndex))];
        foreach (self::ALLOCATION_FIELDS as $field) {
            if (array_key_exists($field, $alloc)) {
                $out[$field] = $alloc[$field];
            }
        }

        $out['return_qty'] = round((float) ($alloc['return_qty'] ?? 0), 2);
        $out['return_loose_qty'] = round((float) ($alloc['return_loose_qty'] ?? 0), 2);
        $out['units_per_pack'] = max(1, (int) ($alloc['units_per_pack'] ?? 1));
        $out['sold_loose_qty'] = round((float) ($alloc['sold_loose_qty'] ?? 0), 2);
        $out['already_returned_loose_qty'] = round((float) ($alloc['already_returned_loose_qty'] ?? 0), 2);
        $out['remaining_returnable_loose_qty'] = round((float) ($alloc['remaining_returnable_loose_qty'] ?? 0), 2);
        $out['sold_qty'] = round((float) ($alloc['sold_qty'] ?? 0), 2);
        $out['already_returned_qty'] = round((float) ($alloc['already_returned_qty'] ?? 0), 2);
        $out['remaining_returnable_qty'] = round((float) ($alloc['remaining_returnable_qty'] ?? 0), 2);
        $out['total_amount'] = round((float) ($alloc['total_amount'] ?? 0), 2);
        $out['status'] = $out['status'] ?? 'pending';
        $out['condition'] = $out['condition'] ?? 'restock';
        $out['reason'] = $out['reason'] ?? 'customer_return';

        return $out;
    }

    private function toRecord(CustomerDebitNote $note): array
    {
        $payload = (array) ($note->payload ?? []);

        return [
            'id' => (string) $note->id,
            'external_id' => $note->external_id,
            'debit_note_number' => $note->debit_note_number,
            'debit_note_date' => $note->debit_note_date?->toDateString(),
            'received_date' => $note->received_date?->toDateString(),
            'customer_id' => $note->customer_id !== null ? (string) $note->customer_id : null,
            'customer_name' => $note->customer_name,
            'customer_gstin' => $note->customer_gstin,
            'customer_phone' => $note->customer_phone,
            'place_of_supply' => $note->place_of_supply,
            'customer_dn_amount' => (float) $note->customer_dn_amount,
            'our_calculated_amount' => (float) $note->our_calculated_amount,
            'variance' => (float) $note->variance,
            'credit_note_option' => $note->credit_note_option,
            'status' => $note->status,
            'lines' => $payload['lines'] ?? [],
            'credit_notes_issued' => $payload['credit_notes_issued'] ?? [],
            'attachment_uri' => $payload['attachment_uri'] ?? null,
            'attachment_name' => $payload['attachment_name'] ?? null,
            'notes' => $payload['notes'] ?? null,
            'audit_log' => $payload['audit_log'] ?? [],
            'settlement' => $payload['settlement'] ?? null,
            'approval_notes' => $payload['approval_notes'] ?? null,
            'approved_by' => $payload['approved_by'] ?? null,
            'approved_at' => $payload['approved_at'] ?? null,
            'created_at' => $note->created_at?->getTimestampMs(),
            'updated_at' => $note->updated_at?->getTimestampMs(),
        ];
    }

    private function actor(Request $request): string
    {
        return $request->user()?->name ?? 'Counter';
    }

    private function rules(bool $create = true): array
    {
        $rules = [
            'debit_note_number' => 'required|string|max:50',
            'debit_note_date' => 'required|date',
            'received_date' => 'nullable|date',
            'customer_id' => 'nullable',
            'customer_name' => 'nullable|string|max:190',
            'customer_gstin' => 'nullable|string|max:20',
            'customer_phone' => 'nullable|string|max:30',
            'place_of_supply' => 'nullable|string|max:60',
            'customer_dn_amount' => 'nullable|numeric|min:0',
            'credit_note_option' => 'nullable|in:A,B',
            'notes' => 'nullable|string|max:5000',
            'attachment_uri' => 'nullable|string|max:2000',
            'attachment_name' => 'nullable|string|max:255',
            'status' => 'nullable|in:' . implode(',', self::STATUSES),
            'settlement' => 'nullable|array',
            'credit_notes_issued' => 'nullable|array',
            'approval_notes' => 'nullable|string|max:2000',
            'lines' => 'required|array|min:1',
            'lines.*.id' => 'nullable|string|max:64',
            'lines.*.product_id' => 'nullable',
            'lines.*.product_name' => 'required|string|max:190',
            'lines.*.hsn_code' => 'nullable|string|max:20',
            'lines.*.batch_no' => 'nullable|string|max:50',
            'lines.*.expiry_date' => 'nullable|string|max:30',
            // Zero packs is fine when loose tablets came back; compute() refuses an empty line.
            'lines.*.customer_qty' => 'required|numeric|min:0',
            'lines.*.customer_loose_qty' => 'nullable|numeric|min:0',
            'lines.*.units_per_pack' => 'nullable|integer|min:1',
            'lines.*.customer_unit_price' => 'required|numeric|min:0',
            'lines.*.customer_gst_percent' => 'nullable|numeric|min:0|max:50',
            'lines.*.allocations' => 'nullable|array',
            'lines.*.allocations.*.invoice_number' => 'nullable|string|max:50',
            'lines.*.allocations.*.return_qty' => 'nullable|numeric|min:0',
            'lines.*.allocations.*.total_amount' => 'nullable|numeric|min:0',
            'lines.*.variance_action' => 'nullable|string|max:30',
            'lines.*.variance_reason' => 'nullable|string|max:255',
            'lines.*.line_status' => 'nullable|string|max:30',
            'lines.*.rejection_reason' => 'nullable|string|max:255',
        ];

        // validate() keeps only the keys it has a rule for, so every field an allocation
        // carries is named here or it never reaches the note.
        foreach ([...self::ALLOCATION_FIELDS, 'id', 'sold_qty', 'sold_loose_qty', 'already_returned_qty',
            'already_returned_loose_qty', 'remaining_returnable_qty', 'remaining_returnable_loose_qty',
            'return_loose_qty', 'units_per_pack'] as $field) {
            $rules["lines.*.allocations.*.{$field}"] ??= 'nullable';
        }

        if ($create) {
            $rules['external_id'] = 'nullable|string|max:100';
        }

        return $rules;
    }
}
