<?php

namespace App\Http\Controllers\Api;

use App\Exceptions\BusinessRuleException;
use App\Models\AuditLog;
use App\Models\CompanySetting;
use App\Models\Counter;
use App\Models\CounterShift;
use App\Models\FinancialYear;
use App\Models\GstLockPeriod;
use App\Models\Invoice;
use App\Models\InvoiceItem;
use App\Models\InvoicePayment;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Services\Sales\PharmacistGate;
use App\Services\Sales\SalespersonAttribution;
use App\Models\StockLedgerEntry;
use App\Models\Store;
use App\Services\Gst\PartyStateResolver;
use App\Support\RestrictedDrugResolver;
use App\Services\Alerts\OperationalAlertService;
use App\Services\Tax\MrpCeiling;
use App\Services\Tax\TaxEngine;
use App\Services\Compliance\ComplianceService;
use App\Services\Webhook\WebhookOutboxService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;
use App\Support\RequestTenant;
use App\Models\AdminWebSession;

class InvoiceController
{
    /**
     * G1-SEC: the store comes from the authenticated counter or the person's
     * checked store scope (RequestTenant), never from the payload, a header the
     * middleware did not vouch for, or "the first store".
     */
    private function resolveStoreId(Request $request): int
    {
        return RequestTenant::requireStoreId($request);
    }

    /**
     * G1-SEC / SEC-05: the counter a bill belongs to. A counter's token names
     * itself; a person (owner/manager on a till route) must name a counter that
     * exists in their store. A payload can never invent or move to another one.
     * An admin web sign-in has no counter, and neither has a bill it filed: null.
     */
    private function resolveBillingCounter(Request $request, int $storeId, ?string $counterCode, bool $isNewBill = true): ?Counter
    {
        // A new bill from an admin sign-in belongs to no counter. A revision of a
        // counter's bill keeps naming that counter, read off the bill below.
        if ($request->attributes->get('admin_web_session') && $isNewBill) {
            return null;
        }

        $tokenCounterId = RequestTenant::counterId($request);
        if ($tokenCounterId !== null) {
            $counter = Counter::where('store_id', $storeId)->find($tokenCounterId);
            if (!$counter) {
                throw ValidationException::withMessages(['counter' => 'This workstation is not on a counter of this store.']);
            }

            return $counter;
        }

        $code = strtoupper(trim((string) $counterCode));
        if (!$isNewBill && $code === AdminWebSession::COUNTER_CODE) {
            return null;
        }
        $counter = $code === '' ? null : Counter::where('store_id', $storeId)->where('counter_code', $code)->first();
        if (!$counter) {
            throw ValidationException::withMessages(['counter_code' => 'Name an existing counter of this store for this bill.']);
        }

        return $counter;
    }

    /** G1-SEC: an invoice is only ever found inside the caller's store. */
    private function findStoreInvoice(Request $request, string $id, array $with = []): Invoice
    {
        $storeId = $this->resolveStoreId($request);

        return Invoice::with($with)
            ->where('store_id', $storeId)
            ->where(function ($q) use ($id) {
                // A till names a bill by the durable id it minted for it; the panel
                // names the numeric row. Either finds this store's bill and nothing else.
                $q->where('id', $id)->orWhere('invoice_number', $id)->orWhere('external_id', $id);
            })
            ->firstOrFail();
    }

    /**
     * What a `customer_id` query means on this store's book. The till's customer rows carry the
     * store's external key (T3.1), so a screen asking by the party it holds must reach the row the
     * register filed, not a comparison against an unrelated integer column. A key no party of this
     * store carries narrows to nothing rather than matching every bill.
     */
    private function partyFilter(int $storeId, string $customerId): int|string
    {
        if (is_numeric($customerId)) {
            return $customerId;
        }

        return Party::where('store_id', $storeId)
            ->where('external_id', $customerId)
            ->value('id') ?? 0;
    }

    public function index(Request $request): JsonResponse
    {
        $storeId = $this->resolveStoreId($request);
        $startDate = $request->query('start_date');
        $endDate = $request->query('end_date');
        $status = $request->query('status');
        $counterCode = $request->query('counter_code');
        $paymentMode = $request->query('payment_mode');
        $search = $request->query('search');

        $totalStoreInvoices = Invoice::where('store_id', $storeId)->count();

        $builder = Invoice::where('store_id', $storeId)
            ->with(['items', 'payments', 'charges.allocations', 'customer', 'interStoreDocument.link.buyerStore:id,name'])
            ->orderBy('id', 'desc');

        // invoice_date is TEXT and the till has written both a bare 'YYYY-MM-DD' and a full
        // timestamp into it, so the window is matched on the date part. A string range against
        // '... 00:00:00' silently drops every bare-date bill, which made "Today" come back empty.
        $from = $startDate ? substr($startDate, 0, 10) : null;
        $to = $endDate ? substr($endDate, 0, 10) : null;
        if ($from) {
            $builder->whereDate('invoice_date', '>=', $from);
        }
        if ($to) {
            $builder->whereDate('invoice_date', '<=', $to);
        }

        // A credit note is an invoice row tagged by module_key, and returns were only ever
        // readable one page of sales at a time. The till's return screen asks for the notes
        // directly. The negative-total form is kept because a return raised on the server by an
        // older panel carries no module_key, and the nulls are coalesced because an untagged
        // plain bill must survive the "invoices" side of the filter.
        $module = strtolower(trim((string) $request->query('module', '')));
        $isNoteSql = "(COALESCE(module_key, '') IN ('credit_note', 'sales_return') OR COALESCE(grand_total, 0) < 0)";
        if ($module === 'credit_notes') {
            $builder->whereRaw($isNoteSql);
        } elseif ($module === 'invoices') {
            $builder->whereRaw("NOT {$isNoteSql}");
        }

        if ($status && strtolower($status) !== 'all') {
            $builder->whereRaw('LOWER(status) = ?', [strtolower($status)]);
        }

        if ($paymentMode && strtolower($paymentMode) !== 'all') {
            $pm = strtolower($paymentMode);
            $builder->where(function ($q) use ($pm) {
                $q->whereRaw('LOWER(payment_mode) = ?', [$pm])
                  ->orWhereHas('payments', function ($pq) use ($pm) {
                      $pq->whereRaw('LOWER(payment_mode) = ?', [$pm]);
                  });
            });
        }

        if ($counterCode && strtolower($counterCode) !== 'all') {
            $builder->where('counter_code', $counterCode);
        }

        // T3.3: the debit note screen allocates a complaint against the bills that party took
        // delivery of, and the party ledger lists the same documents. The store scope is applied
        // above this, so an id borrowed from another book's party matches nothing here.
        $customerId = trim((string) $request->query('customer_id', ''));
        if ($customerId !== '' && strtolower($customerId) !== 'all') {
            $builder->where('customer_id', $this->partyFilter($storeId, $customerId));
        }

        if ($search) {
            $searchTrimmed = trim($search);
            $builder->where(function ($q) use ($searchTrimmed) {
                $q->where('invoice_number', 'like', "%{$searchTrimmed}%")
                  // T3.3: a credit note is about the bill it credits, so the return screen can
                  // ask the store for one bill's notes instead of paging the whole register.
                  ->orWhere('original_invoice_number', 'like', "%{$searchTrimmed}%")
                  ->orWhere('customer_name', 'like', "%{$searchTrimmed}%")
                  ->orWhere('customer_phone', 'like', "%{$searchTrimmed}%")
                  ->orWhere('patient_name', 'like', "%{$searchTrimmed}%")
                  ->orWhere('doctor_name', 'like', "%{$searchTrimmed}%")
                  ->orWhereHas('items', function ($iq) use ($searchTrimmed) {
                      $iq->where('product_name', 'like', "%{$searchTrimmed}%")
                        ->orWhere('batch_no', 'like', "%{$searchTrimmed}%");
                  });
            });
        }

        // A till polling in the background only wants what the store touched since its
        // last beat; asking for the newest page instead re-reads the same bills forever.
        // The window is compared in the app's own timezone because that is how the
        // timestamps were written, while the watermark arrives as a UTC ISO instant.
        $updatedSince = trim((string) $request->query('updated_since', ''));
        if ($updatedSince !== '') {
            try {
                $since = \Illuminate\Support\Carbon::parse($updatedSince)
                    ->setTimezone((string) config('app.timezone'))
                    ->toDateTimeString();
                $builder->where('updated_at', '>=', $since)
                    ->reorder()
                    ->orderBy('updated_at')
                    ->orderBy('id');
            } catch (\Throwable) {
                // An unreadable watermark answers the normal newest-first page.
            }
        }

        $perPage = min(500, max(1, (int)$request->query('per_page', 20)));
        $paginated = $builder->paginate($perPage);

        $compliance = app(ComplianceService::class);
        $paginated->getCollection()->transform(fn (Invoice $invoice) => $compliance->decorate($invoice->decorateInterStore()));

        $response = $paginated->toArray();
        $response['total_store_invoices'] = $totalStoreInvoices;
        $response['store_id'] = $storeId;

        return response()->json($response);
    }

    /**
     * Authoritative Online Invoice Creation:
     * - Runs in single atomic DB transaction
     * - Checks idempotency & deduplication
     * - Enforces period locks (GST & Financial Year)
     * - Enforces Customer credit limits
     * - Atomic row-level locking on batches to verify stock & prevent overselling
     * - Authoritative tax & totals calculation
     * - Authoritative sequential numbering
     * - Real-time SSE delta broadcast to all connected devices
     */
    public function store(Request $request): JsonResponse
    {
        $storeId = $this->resolveStoreId($request);
        $store = Store::find($storeId);
        if ($store && !$store->is_active) {
            return response()->json([
                'success' => false,
                'error' => 'STORE_DISABLED',
                'message' => 'Store is currently disabled by Admin. Billing and transactions are prohibited.',
            ], 403);
        }

        $validated = $request->validate([
            'store_id' => 'nullable',
            'store_code' => 'nullable|string|max:50',
            'idempotency_key' => 'nullable|string|max:100',
            'external_id' => 'nullable|string|max:100',
            'invoice_number' => 'nullable|string|max:50',
            'invoice_date' => 'nullable|date',
            'due_date' => 'nullable|date',
            'credit_override_id' => 'nullable|integer',
            'customer_id' => 'nullable',
            'customer_name' => 'nullable|string|max:150',
            'customer_phone' => 'nullable|string|max:20',
            'customer_gstin' => 'nullable|string|max:20',
            'place_of_supply' => 'nullable|string|max:50',
            'payment_mode' => 'nullable|string|max:30',
            'paid_amount' => 'nullable|numeric',
            'payments' => 'nullable|array',
            'payments.*.mode' => 'nullable|string|max:40',
            'payments.*.amount' => 'required_with:payments|numeric|min:0',
            'payments.*.tendered_amount' => 'nullable|numeric|min:0',
            'payments.*.change_amount' => 'nullable|numeric|min:0',
            'payments.*.reference_no' => 'nullable|string|max:100',
            'payments.*.status' => 'nullable|string|max:30',
            'payments.*.extra_fields' => 'nullable|array',
            'payments.*.notes' => 'nullable|string',
            'counter_id' => 'nullable',
            'counter_code' => 'nullable|string|max:20',
            'location_name' => 'nullable|string|max:100',
            'patient_name' => 'nullable|string|max:100',
            'doctor_name' => 'nullable|string|max:100',
            'doctor_reg_no' => 'nullable|string|max:50',
            'bill_discount_percent' => 'nullable|numeric',
            'bill_discount_amount' => 'nullable|numeric',
            'manual_round_off' => 'nullable|numeric',
            'tax_mode' => 'nullable|in:inclusive,exclusive',
            'gst_type' => 'nullable|in:regular,composition,no_tax,unregistered',
            'is_inter_state' => 'nullable|boolean',
            'is_offline_temp' => 'nullable|boolean',
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'required',
            'items.*.product_name' => 'nullable|string',
            'items.*.batch_id' => 'nullable',
            'items.*.batch_no' => 'nullable|string',
            'items.*.expiry_date' => 'nullable|string',
            // Loose-only sales legitimately carry qty = 0; the total base-unit
            // check inside the transaction is the real invariant.
            'items.*.qty' => 'required|numeric|min:0',
            'items.*.loose_qty' => 'nullable|numeric|min:0',
            'items.*.free_qty' => 'nullable|numeric|min:0',
            'items.*.free_loose_qty' => 'nullable|numeric|min:0',
            'items.*.units_per_pack' => 'nullable|integer|min:1',
            'items.*.unit_name' => 'nullable|string|max:50',
            'items.*.sub_unit_name' => 'nullable|string|max:50',
            'items.*.unit_price' => 'required|numeric|min:0',
            'items.*.discount_percent' => 'nullable|numeric|min:0',
            'items.*.discount_amount' => 'nullable|numeric|min:0',
            'items.*.gst_percent' => 'nullable|numeric|min:0',
            // Which documented rate the line was billed on (sel_rate, mrp, ptr,
            // pts, loose_rate…). The server stores it so an offline review can
            // tell a PTR sale from a retyped price.
            'items.*.rate_basis' => 'nullable|string|max:20',
            // Accepted so the master catalog keeps whatever the till printed, but
            // never the ceiling a line is measured against — that is the MRP on file.
            'items.*.mrp' => 'nullable|numeric|min:0',
            // EXP-02: income ledgers billed below the item table. A charge is money, never a
            // stock line; the shared tax engine prices it against the same bill.
            'charges' => 'nullable|array',
            'charges.*.external_id' => 'nullable|string|max:64',
            'charges.*.seq' => 'nullable|integer|min:1',
            'charges.*.head_code' => 'required|string|max:40',
            'charges.*.head_name' => 'nullable|string|max:100',
            'charges.*.note' => 'nullable|string|max:1000',
            'charges.*.amount' => 'required|numeric',
            'charges.*.gst_percent' => 'nullable|numeric|min:0|max:100',
            'charges.*.cess_percent' => 'nullable|numeric|min:0|max:100',
            'charges.*.spread_method' => 'nullable|in:value,quantity,weight',
            'charges.*.include_in_assessable' => 'nullable|boolean',
            'charges.*.place_of_supply' => 'nullable|string|max:60',
            'charges.*.sac_code' => 'nullable|string|max:20',
            // APR-003..010: the grant that settles what the profile deferred.
            'approval_token' => 'nullable|string|max:128',
            'approval_reason' => 'nullable|string|max:1000',
            // GAP-01 / SPR-010: the person the bill credits. Resolved against
            // the store and the counter rather than validated as a bare id.
            'salesperson_id' => 'nullable',
            'salesperson_name' => 'nullable|string|max:191',
            // GAP-02 / PHR-004: who vouched for a restricted line. The PIN is
            // judged by the pharmacist's own hash, not by a rule applied here.
            'pharmacist_id' => 'nullable',
            'pharmacist_pin' => 'nullable|string|max:64',
        ]);

        $externalId = $validated['idempotency_key'] ?? $validated['external_id'] ?? null;

        // 1. Idempotency Check: if already created, return existing invoice safely
        if ($externalId) {
            $existing = Invoice::where('store_id', $storeId)
                ->where('external_id', $externalId)
                ->with('items')
                ->first();

            if ($existing) {
                return response()->json([
                    'success' => true,
                    'is_idempotent_replay' => true,
                    'invoice' => $existing->load(['items', 'payments', 'charges.allocations']),
                    'message' => 'Invoice retrieved via idempotency token.',
                ], 200);
            }
        }

        $invoiceDate = !empty($validated['invoice_date'])
            ? substr($validated['invoice_date'], 0, 10)
            : now()->toDateString();
        $periodMonth = substr($invoiceDate, 0, 7);

        // 2. Enforce Period Locks
        $gstLocked = GstLockPeriod::where('store_id', $storeId)
            ->where('period_month', $periodMonth)
            ->where('is_locked', true)
            ->exists();
        if ($gstLocked) {
            return response()->json([
                'success' => false,
                'error' => "Cannot create invoice: GST period {$periodMonth} is locked for compliance.",
            ], 422);
        }

        $fyLocked = FinancialYear::where('store_id', $storeId)
            ->where('is_locked', true)
            ->where('start_date', '<=', $invoiceDate)
            ->where('end_date', '>=', $invoiceDate)
            ->exists();
        if ($fyLocked) {
            return response()->json([
                'success' => false,
                'error' => "Cannot create invoice: The financial year for date {$invoiceDate} is locked.",
            ], 422);
        }

        // 3. Resolve Customer & Check Credit Limit
        $customerId = $validated['customer_id'] ?? null;
        $party = null;
        if ($customerId) {
            $party = is_numeric($customerId)
                ? Party::where('store_id', $storeId)->find($customerId)
                : Party::where('store_id', $storeId)->where('external_id', $customerId)->first();

            if (!$party) {
                $party = is_numeric($customerId)
                    ? Party::find($customerId)
                    : Party::where('external_id', $customerId)->first();
            }
        }

        // Auto-match or auto-create customer if customer details are provided
        if (!$party) {
            $cleanPhone = !empty($validated['customer_phone']) ? trim($validated['customer_phone']) : null;
            $cleanName = !empty($validated['customer_name']) ? trim($validated['customer_name']) : null;
            $isWalkIn = empty($cleanName) || in_array(strtolower($cleanName), ['walk-in', 'walk-in customer', 'walk in']);

            if (!empty($cleanPhone)) {
                $party = Party::where('type', 'customer')
                    ->where(function ($q) use ($storeId) {
                        $q->where('store_id', $storeId)->orWhereNull('store_id');
                    })
                    ->where('phone', $cleanPhone)
                    ->first();
            }

            if (!$party && !$isWalkIn) {
                $party = Party::where('type', 'customer')
                    ->where(function ($q) use ($storeId) {
                        $q->where('store_id', $storeId)->orWhereNull('store_id');
                    })
                    ->where('name', $cleanName)
                    ->first();
            }

            // MST-02: a phone number is a deliberate identity; a bare typed name
            // is not. Create a master only when the caller supplied a real phone.
            $phoneDigits = $cleanPhone ? strlen(preg_replace('/\D/', '', $cleanPhone)) : 0;
            if (!$party && $phoneDigits >= 10) {
                $partyGstin = !empty($validated['customer_gstin']) ? strtoupper(trim($validated['customer_gstin'])) : null;
                $party = Party::create([
                    'store_id' => $storeId,
                    'type' => 'customer',
                    'name' => !$isWalkIn ? $cleanName : ("Customer " . substr(preg_replace('/\D/', '', $cleanPhone), -4)),
                    'phone' => $cleanPhone,
                    'gstin' => $partyGstin,
                    'state_code' => app(PartyStateResolver::class)->resolve(
                        $validated['state_code'] ?? null,
                        $partyGstin,
                        Store::find($storeId)
                    ),
                    'credit_limit' => 0,
                    'opening_balance' => 0,
                    'current_balance' => 0,
                    'is_active' => true,
                    'version' => 1,
                    'external_id' => $customerId ?: ('cust_' . time() . '_' . substr(md5(uniqid()), 0, 6)),
                ]);
            }
        }

        // If party already found but phone is missing in party record, save customer_phone to party
        if ($party && empty($party->phone) && !empty($validated['customer_phone'])) {
            $party->phone = trim($validated['customer_phone']);
            $party->save();
        }

        // 4. Check Store Settings (e.g. Negative Stock Allowed)
        $storeSetting = CompanySetting::where('store_id', $storeId)
            ->where('key', 'inventory_settings')
            ->first();
        $allowNegativeStock = $storeSetting ? (bool)($storeSetting->value['allow_negative_stock'] ?? true) : true;

        // PRF-003: the counter's profile is a ceiling over the store's own
        // switch, so a till whose profile forbids selling beyond stock cannot
        // do it even in a store that allows negative stock.
        $profile = \App\Http\Middleware\AuthenticateCounterProfile::profile($request);
        $sellBeyondStock = $profile === null
            || app(\App\Services\Counter\CounterProfilePolicy::class)->sellBeyondStockAllowed($profile);
        $allowNegativeStock = $allowNegativeStock && $sellBeyondStock;

        $billingCounter = $this->resolveBillingCounter($request, $storeId, $validated['counter_code'] ?? null);

        // GAP-01 / SPR-002, 006: who sold this bill, answered exactly the way
        // an offline upload answers it.
        $salesperson = SalespersonAttribution::resolve(
            $storeId,
            $billingCounter?->id,
            $validated['salesperson_id'] ?? null,
            $validated['salesperson_name'] ?? null
        );

        // PRF-003/Q9: the profile's threshold answers arrived with the request.
        // A grant is redeemed inside the transaction that writes the bill, so a
        // failed save leaves it usable and a saved bill cannot replay it.
        $requiredApprovals = (array) $request->attributes->get('counter_approvals_required', []);
        $approvalToken = $validated['approval_token'] ?? null;

        // GAP-02 / PHR-004: a line the owner's schedule list marks restricted is
        // written only over a registered pharmacist's own PIN. The till's prompt
        // is a courtesy; this answer is the rule, and it is the same one the
        // offline upload is measured with.
        $restrictedItems = RestrictedDrugResolver::forLines((int) $storeId, (array) ($validated['items'] ?? []));
        $pharmacist = PharmacistGate::require(
            (int) $storeId,
            $billingCounter?->id,
            $restrictedItems,
            $validated['pharmacist_id'] ?? null,
            $validated['pharmacist_pin'] ?? null
        );

        // 5. Execute Atomic Creation Transaction
        try {
            $result = DB::transaction(function () use (
                $request,
                $billingCounter,
                $storeId,
                $validated,
                $externalId,
                $invoiceDate,
                $party,
                $allowNegativeStock,
                $sellBeyondStock,
                $salesperson,
                $requiredApprovals,
                $approvalToken,
                $pharmacist,
                $restrictedItems
            ) {
                // G1-SEC / SEC-05: resolved from the token before the transaction.
                $counter = $billingCounter;
                $counterCode = $counter?->counter_code ?? AdminWebSession::COUNTER_CODE;
                $counterId = $counter?->id;

                // DOC-001: the server issues the number inside this transaction.
                // Whatever number the client showed on screen is ignored; the
                // store has one continuous series and the counter never splits it.
                $allocation = app(\App\Services\DocumentNumbering\NumberAllocator::class)->reserve(
                    (int) $storeId,
                    'sales_invoice',
                    $invoiceDate,
                    ['document_table' => 'invoices']
                );

                $finalInvoiceNumber = $allocation->number;

                // Process Line Items & Deduct Stock Atomically
                $calculatedSubtotal = 0.0;
                $calculatedLineDiscountTotal = 0.0;
                $calculatedTaxTotal = 0.0;
                $processedItems = [];
                $affectedBatchStockUpdates = [];
                $hasNegativeStockDeduction = false;
                // TAX-02: the ceiling is the store's to switch off; it applies unless it says otherwise.
                $mrpCappingEnforced = MrpCeiling::enforcedFor(Store::find($storeId));

                foreach ($validated['items'] as $lineIndex => $item) {
                    $lineNumber = $lineIndex + 1;
                    $productId = $item['product_id'];
                    $product = is_numeric($productId)
                        ? Product::where('store_id', $storeId)->find($productId)
                        : Product::where('store_id', $storeId)->where('external_id', $productId)->first();

                    if (!$product) {
                        $product = Product::where('store_id', $storeId)
                            ->where('name', $item['product_name'] ?? '')
                            ->first();
                    }

                    if (!$product) {
                        // G1-SEC / SEC-04: a product of another store is a refused
                        // reference, never a "master catalog" fallback.
                        $foreign = is_numeric($productId)
                            ? Product::whereKey($productId)->where('store_id', '!=', $storeId)->exists()
                            : Product::where('external_id', $productId)->where('store_id', '!=', $storeId)->exists();
                        if ($foreign) {
                            throw new \DomainException("Line {$lineNumber}: '" . ($item['product_name'] ?? $productId) . "' is not a product of this store.");
                        }
                    }

                    if (!$product) {
                        $product = Product::create([
                            'store_id' => $storeId,
                            'name' => $item['product_name'] ?? ('Product #' . $productId),
                            'unit_price' => (float)$item['unit_price'],
                            'current_stock' => 100,
                            'units_per_pack' => 1,
                        ]);
                    }

                    // Batch Resolution with Row-Level Lock
                    // G1-SEC / SEC-04: every batch lookup is held to this store and
                    // this line's product; a batch id from elsewhere is refused.
                    $batch = null;
                    if (!empty($item['batch_id'])) {
                        $byId = is_numeric($item['batch_id'])
                            ? ProductBatch::whereKey($item['batch_id'])
                            : ProductBatch::where('external_id', $item['batch_id']);
                        $batch = (clone $byId)
                            ->where('store_id', $storeId)
                            ->where('product_id', $product->id)
                            ->lockForUpdate()
                            ->first();
                        if (!$batch && $byId->exists()) {
                            throw new \DomainException("Line {$lineNumber}: batch " . ($item['batch_no'] ?? $item['batch_id']) . " does not belong to '{$product->name}' in this store.");
                        }
                    }

                    if (!$batch && !empty($item['batch_no'])) {
                        $batch = ProductBatch::where('store_id', $storeId)
                            ->where('product_id', $product->id)
                            ->where('batch_no', $item['batch_no'])
                            ->lockForUpdate()
                            ->first();
                    }

                    if (!$batch) {
                        // Fallback to this store's first batch of the product.
                        $batch = ProductBatch::where('store_id', $storeId)
                            ->where('product_id', $product->id)
                            ->lockForUpdate()
                            ->first();
                    }

                    $qty = (float)$item['qty'];
                    $looseQty = (float)($item['loose_qty'] ?? 0);
                    $freeQty = (float)($item['free_qty'] ?? 0);
                    $freeLooseQty = (float)($item['free_loose_qty'] ?? 0);
                    $unitsPerPack = (int)($item['units_per_pack'] ?? $batch?->units_per_pack ?? $product->units_per_pack ?: 1);
                    $unitsPerPack = max(1, $unitsPerPack);
                    // Bonus units are not billed but still leave stock.
                    $totalBaseUnits = (($qty + $freeQty) * $unitsPerPack) + $looseQty + $freeLooseQty;

                    if ($totalBaseUnits <= 0) {
                        throw new BusinessRuleException(
                            'QUANTITY_REQUIRED',
                            "Enter a quantity for '{$product->name}'.",
                            'quantity_positive',
                            $lineNumber,
                            'qty',
                            'Use packs and/or loose units, for example 2+5.'
                        );
                    }
                    if ($unitsPerPack > 1 && $qty != floor($qty)) {
                        throw new BusinessRuleException(
                            'PACKS_MUST_BE_WHOLE',
                            "Packs must be a whole number for '{$product->name}'.",
                            'whole_packs',
                            $lineNumber,
                            'qty',
                            'Enter 2+5 for two packs and five loose units.'
                        );
                    }
                    if ($unitsPerPack > 1 && $freeQty != floor($freeQty)) {
                        throw new BusinessRuleException(
                            'PACKS_MUST_BE_WHOLE',
                            "Free packs must be a whole number for '{$product->name}'.",
                            'whole_packs',
                            $lineNumber,
                            'free_qty',
                            'Enter free packs as a whole number.'
                        );
                    }
                    if (($looseQty > 0 || $freeLooseQty > 0) && !($product->allow_loose_sale ?? true)) {
                        throw new BusinessRuleException(
                            'LOOSE_NOT_ALLOWED',
                            "Loose units are not enabled for '{$product->name}'.",
                            'loose_permission',
                            $lineNumber,
                            'loose_qty',
                            'Enter whole packs only.'
                        );
                    }

                    if (!$batch) {
                        $batch = ProductBatch::create([
                            'store_id' => $storeId,
                            'product_id' => $product->id,
                            'batch_no' => $item['batch_no'] ?? 'BATCH-01',
                            // An unknown expiry stays unknown; it is printed on the bill.
                            'expiry_date' => $item['expiry_date'] ?? null,
                            'stock_qty' => 0,
                            'mrp' => $product->mrp ?? $item['unit_price'],
                            'selling_rate' => $item['unit_price'],
                            'units_per_pack' => $unitsPerPack,
                            'status' => 'active',
                        ]);
                    } else {
                        $batchStatus = strtolower((string) ($batch->status ?? 'active'));
                        if (in_array($batchStatus, ['blocked', 'quarantined', 'expired'], true)) {
                            throw new BusinessRuleException(
                                'BATCH_NOT_BILLABLE',
                                "Batch '{$batch->batch_no}' of '{$product->name}' is {$batchStatus} and cannot be billed.",
                                'batch_status',
                                $lineNumber,
                                'batch_id',
                                'Select an active batch or change the batch status in Masters.'
                            );
                        }
                    }

                    // G11-TAX / TAX-02: nothing may be charged above the printed MRP. The
                    // masters set the ceiling — the batch's own, the product's when the
                    // batch carries none — so a rate typed over it is refused before any
                    // stock moves. A payload's `mrp` is never the limit.
                    $mrpCap = MrpCeiling::rateCap($product, $batch, $item, $unitsPerPack);
                    if ($mrpCappingEnforced && MrpCeiling::isBreach((float) $item['unit_price'], $mrpCap)) {
                        throw new BusinessRuleException(
                            'MRP_EXCEEDED',
                            "'{$product->name}' is billed at Rs {$item['unit_price']} against a ceiling of Rs " . number_format((float) $mrpCap, 2) . '.',
                            'mrp_ceiling',
                            $lineNumber,
                            'unit_price',
                            strtolower((string) ($item['rate_basis'] ?? '')) === 'loose_rate'
                                ? 'A loose rate cannot pass the pack MRP divided by the units in the pack.'
                                : 'Reduce the rate to the MRP, or correct the MRP on the batch.'
                        );
                    }

                    // Check Stock Availability
                    $currentBatchStock = (float)$batch->stock_qty;
                    if ($currentBatchStock < $totalBaseUnits && !$allowNegativeStock) {
                        throw new BusinessRuleException(
                            'INSUFFICIENT_STOCK',
                            "Insufficient stock for '{$product->name}' (Batch: {$batch->batch_no}).",
                            'stock_available',
                            $lineNumber,
                            'batch_id',
                            $sellBeyondStock
                                ? "Available: {$currentBatchStock}, requested: {$totalBaseUnits}. Reduce the quantity or pick another batch."
                                : "Available: {$currentBatchStock}, requested: {$totalBaseUnits}. This counter's profile does not allow selling beyond stock."
                        );
                    }

                    $newBatchStock = $currentBatchStock - $totalBaseUnits;
                    $isNegative = $newBatchStock < 0;
                    if ($isNegative) {
                        $hasNegativeStockDeduction = true;
                    }

                    // Update Batch & Product Stock
                    $batch->update(['stock_qty' => $newBatchStock]);
                    $product->decrement('current_stock', $totalBaseUnits);

                    $affectedBatchStockUpdates[] = [
                        'product_id' => $product->id,
                        'batch_id' => $batch->id,
                        'batch_no' => $batch->batch_no,
                        'remaining_stock' => $newBatchStock,
                        'qty_deducted' => $totalBaseUnits,
                    ];

                    $processedItems[] = [
                        'product_id' => $product->id,
                        'product_name' => $product->name,
                        'hsn_code' => $product->hsn_sac_code ?? '30049099',
                        'batch_no' => $batch->batch_no,
                        'expiry_date' => $batch->expiry_date ? $batch->expiry_date->toDateString() : null,
                        'qty' => $qty,
                        'loose_qty' => $looseQty,
                        'free_qty' => $freeQty,
                        'free_loose_qty' => $freeLooseQty,
                        'units_per_pack' => $unitsPerPack,
                        'unit_name' => $item['unit_name'] ?? $product->unit_name,
                        'sub_unit_name' => $item['sub_unit_name'] ?? $product->sub_unit_name,
                        'unit_price' => (float)$item['unit_price'],
                        'mrp' => (float)($item['mrp'] ?? $product->mrp ?? $item['unit_price']),
                        'rate_basis' => $item['rate_basis'] ?? null,
                        'discount_percent' => (float)($item['discount_percent'] ?? 0),
                        'discount_amount' => (float)($item['discount_amount'] ?? 0),
                        'gst_percent' => (float)($item['gst_percent'] ?? $product->gst_percent ?? 0),
                        'cess_percent' => (float)($item['cess_percent'] ?? 0),
                        'batch_ref' => $batch,
                        'total_base_units' => $totalBaseUnits,
                        'is_negative' => $isNegative,
                    ];
                }

                // Resolve Store Tax Profile
                $storeModel = Store::find($storeId);
                $storeStateCode = $storeModel ? ($storeModel->state_code ?: '32') : '32';
                $taxPolicy = app(\App\Services\Tax\StoreTaxPolicy::class)->forStore($storeId);
                $storeGstType = $taxPolicy['gst_type'];

                // The buyer, not the till's header, decides where the sale is supplied.
                $placeOfSupply = app(\App\Services\Tax\PlaceOfSupply::class)
                    ->forDocument($storeModel, $party, $party?->gstin ?? ($validated['customer_gstin'] ?? null));

                $effectiveGstType = ($taxPolicy['allow_override'] && !empty($validated['gst_type'])) ? $validated['gst_type'] : $storeGstType;
                $effectiveTaxMode = ($taxPolicy['allow_override'] && !empty($validated['tax_mode'])) ? $validated['tax_mode'] : $taxPolicy['tax_mode'];
                $isComposition = in_array($effectiveGstType, ['composition', 'no_tax', 'unregistered'], true);

                // Authoritative Tax Calculation via TaxEngine
                $engineLines = [];
                foreach ($processedItems as $pIdx => $pItem) {
                    $engineLines[] = [
                        'line_id' => (string)$pIdx,
                        'product_id' => (string)$pItem['product_id'],
                        'product_name' => $pItem['product_name'],
                        'hsn_code' => $pItem['hsn_code'],
                        'qty' => $pItem['qty'],
                        'loose_qty' => $pItem['loose_qty'],
                        'free_qty' => $pItem['free_qty'],
                        'free_loose_qty' => $pItem['free_loose_qty'],
                        'units_per_pack' => $pItem['units_per_pack'],
                        'unit_price' => $pItem['unit_price'],
                        'mrp' => $pItem['mrp'],
                        'rate_basis' => $pItem['rate_basis'],
                        'discount_percent' => $pItem['discount_percent'],
                        'discount_amount' => $pItem['discount_amount'],
                        'gst_percent' => $pItem['gst_percent'],
                        'cess_percent' => $pItem['cess_percent'],
                    ];
                }

                // EXP-02: a charge is only as good as the ledger it belongs to, and a ledger
                // belongs to exactly one store (R12) — so the income lines are resolved against
                // this store's own heads before a single row of the bill is written.
                $chargeService = app(\App\Services\Sales\InvoiceChargeService::class);
                $engineCharges = !empty($validated['charges'])
                    ? $chargeService->resolveForStore((int) $storeId, $validated['charges'], $placeOfSupply['label'])
                    : [];

                $taxDoc = TaxEngine::calculateDocumentTaxes([
                    'store_state' => $storeStateCode,
                    'customer_gstin' => $party ? $party->gstin : ($validated['customer_gstin'] ?? null),
                    'place_of_supply' => $placeOfSupply['code'],
                    'default_tax_mode' => $effectiveTaxMode,
                    'gst_type' => $effectiveGstType,
                    'is_composition' => $isComposition,
                    'lines' => $engineLines,
                    'charges' => $engineCharges,
                    'bill_discount' => [
                        'type' => !empty($validated['bill_discount_percent']) ? 'percent' : 'amount',
                        'value' => (float)(!empty($validated['bill_discount_percent']) ? $validated['bill_discount_percent'] : ($validated['bill_discount_amount'] ?? 0)),
                    ],
                    'auto_round_off' => !isset($validated['manual_round_off']),
                    'manual_round_off' => isset($validated['manual_round_off']) ? (float)$validated['manual_round_off'] : null,
                ]);

                $chargeService->assertStaysPayable($taxDoc);

                $calculatedSubtotal = $taxDoc['gross_subtotal'];
                $taxableSubtotal = $taxDoc['taxable_subtotal'];
                $totalDiscount = $taxDoc['line_discount_total'] + $taxDoc['bill_discount_total'];
                $calculatedTaxTotal = $taxDoc['total_tax'];
                $roundOff = $taxDoc['round_off'];
                $grandTotal = $taxDoc['grand_total'];

                // Resolve Payment Lines and Credit. The settlement service owns
                // the tender/applied split, the change, the walk-in rule and the
                // store's reference policy — the invoice must not recompute it.
                $settlement = app(\App\Services\Payments\TenderSettlementService::class)->settle(
                    (float) $grandTotal,
                    $validated['payments'] ?? null,
                    $validated['paid_amount'] ?? null,
                    $validated['payment_mode'] ?? null,
                    $party,
                    (int) $storeId
                );

                $paymentLines = $settlement['lines'];
                $creditPortion = $settlement['credit'];
                $cashPortion = $settlement['cash'];
                $digitalPortion = $settlement['digital'];
                $giftCardPortion = $settlement['gift_card'];
                $totalPaid = $settlement['paid'];
                $primaryPaymentMode = $settlement['primary_mode'];
                $paymentStatus = $settlement['payment_status'];

                $creditStore = $store ?? Store::findOrFail($storeId);
                $creditService = app(\App\Services\Credit\CreditControlService::class);
                $singleOverride = $creditService->assertBillingAllowed(
                    $creditStore,
                    $party,
                    (float) $creditPortion,
                    isset($validated['credit_override_id']) ? (int) $validated['credit_override_id'] : null,
                    $validated['external_id'] ?? null
                );
                $creditDaysApplied = $creditService->effectiveCreditDays($creditStore, $party);
                $computedDueDate = $validated['due_date']
                    ?? \Illuminate\Support\Carbon::parse($invoiceDate, \App\Services\StoreClock::timezone($creditStore))
                        ->addDays($creditDaysApplied)
                        ->toDateString();

                // Create Invoice Record
                $invoice = Invoice::create([
                    'store_id' => $storeId,
                    'counter_id' => $counterId,
                    'counter_code' => $counterCode,
                    'location_name' => $validated['location_name'] ?? ($counter?->location_name ?? 'Shop Floor'),
                    // SPR-010: the id is the person; the name is what they were
                    // called the day this bill was printed.
                    'salesperson_id' => $salesperson['salesperson_id'] ?? null,
                    'salesperson_name' => $salesperson['salesperson_name'] ?? null,
                    // PHR-005: the registration as it read at the moment the
                    // pharmacist vouched, not a live reference to their row.
                    'pharmacist_id' => $pharmacist['pharmacist_id'] ?? null,
                    'pharmacist_name' => $pharmacist['pharmacist_name'] ?? null,
                    'pharmacist_reg_no' => $pharmacist['pharmacist_reg_no'] ?? null,
                    'pharmacist_confirmed_at' => $pharmacist['pharmacist_confirmed_at'] ?? null,
                    'module_key' => 'invoice',
                    'invoice_number' => $finalInvoiceNumber,
                    'invoice_date' => $invoiceDate,
                    'due_date' => $computedDueDate,
                    'credit_days_applied' => $creditDaysApplied,
                    'customer_id' => $party ? $party->id : null,
                    'customer_name' => $party ? $party->name : ($validated['customer_name'] ?? 'Walk-in Customer'),
                    'customer_gstin' => $party ? $party->gstin : ($validated['customer_gstin'] ?? null),
                    'customer_phone' => !empty($validated['customer_phone']) ? $validated['customer_phone'] : ($party ? $party->phone : null),
                    'place_of_supply' => $placeOfSupply['label'],
                    'subtotal' => $calculatedSubtotal,
                    'taxable_subtotal' => $taxableSubtotal,
                    'discount_total' => $totalDiscount,
                    'tax_total' => $calculatedTaxTotal,
                    'cgst_total' => $taxDoc['cgst_total'],
                    'sgst_total' => $taxDoc['sgst_total'],
                    'igst_total' => $taxDoc['igst_total'],
                    'cess_total' => $taxDoc['cess_total'],
                    'round_off' => $roundOff,
                    'grand_total' => $grandTotal,
                    'store_state_code' => $storeStateCode,
                    'paid_amount' => $totalPaid,
                    'payment_mode' => $primaryPaymentMode,
                    'payment_status' => $paymentStatus,
                    'status' => 'issued',
                    'patient_name' => $validated['patient_name'] ?? null,
                    'doctor_name' => $validated['doctor_name'] ?? null,
                    'doctor_reg_no' => $validated['doctor_reg_no'] ?? null,
                    'external_id' => $externalId,
                    'synced_at' => now(),
                ]);

                if ($singleOverride !== null) {
                    $creditService->consumeSingleBillOverride($singleOverride, $invoice, $request->user()?->id);
                }
                if ($party !== null) {
                    $creditService->recalculateCustomerStatus($creditStore, $party);
                }

                // The registry row now points at the bill it numbered, in the
                // same transaction that commits the bill (DOC-002).
                app(\App\Services\DocumentNumbering\NumberAllocator::class)
                    ->attach($allocation, 'invoices', (int) $invoice->id);

                // APR-003..010: settle what the profile deferred. A ceiling was
                // already refused by the gate; this redeems the grant for the
                // thresholds, exactly once, or rolls the bill back.
                app(\App\Services\Counter\ApprovalService::class)->settle(
                    $requiredApprovals,
                    $approvalToken,
                    (int) $storeId,
                    $counterId !== null ? (int) $counterId : null,
                    \App\Services\Counter\ApprovalService::DOCUMENT_INVOICE,
                    $externalId,
                    (int) $invoice->id
                );

                // PHR-004, Q1: the confirmation is written with the document it
                // released, so a save that never happened leaves no pharmacist
                // standing behind a bill.
                if ($pharmacist !== null) {
                    PharmacistGate::record(
                        (int) $storeId,
                        $counterId !== null ? (int) $counterId : null,
                        PharmacistGate::DOCUMENT_SALE,
                        (string) $invoice->id,
                        (string) $invoice->invoice_number,
                        $pharmacist,
                        $restrictedItems
                    );
                }

                // Insert Items & Stock Ledger Entries
                $itemIdsByLine = [];
                foreach ($taxDoc['lines'] as $cIdx => $cItem) {
                    $pItem = $processedItems[$cIdx];
                    $invoiceItem = InvoiceItem::create([
                        'invoice_id' => $invoice->id,
                        'product_id' => $pItem['product_id'],
                        'product_name' => $pItem['product_name'],
                        'batch_no' => $pItem['batch_no'],
                        'expiry_date' => $pItem['expiry_date'],
                        'qty' => $cItem['qty'],
                        'loose_qty' => $cItem['loose_qty'],
                        'free_qty' => $pItem['free_qty'],
                        'free_loose_qty' => $pItem['free_loose_qty'],
                        'units_per_pack' => $cItem['units_per_pack'],
                        'unit_name' => $pItem['unit_name'] ?? null,
                        'sub_unit_name' => $pItem['sub_unit_name'] ?? null,
                        'unit_price' => $cItem['unit_price'],
                        'mrp' => $pItem['mrp'],
                        'rate_basis' => $pItem['rate_basis'],
                        'discount_percent' => $pItem['discount_percent'],
                        'discount_amount' => $cItem['line_discount'],
                        'allocated_discount' => $cItem['allocated_bill_discount'],
                        'taxable_amount' => $cItem['taxable_amount'],
                        'gst_percent' => $cItem['gst_rate'],
                        'cgst_amount' => $cItem['cgst_amount'],
                        'sgst_amount' => $cItem['sgst_amount'],
                        'igst_amount' => $cItem['igst_amount'],
                        'cess_rate' => $cItem['cess_rate'],
                        'cess_amount' => $cItem['cess_amount'],
                        'tax_amount' => $cItem['total_tax'],
                        'total_amount' => $cItem['total_amount'],
                    ]);

                    $itemIdsByLine[(string) $cIdx] = (int) $invoiceItem->id;

                    StockLedgerEntry::create([
                        'store_id' => $storeId,
                        'product_id' => $pItem['product_id'],
                        'batch_id' => $pItem['batch_ref']->id,
                        'counter_id' => $counterId,
                        'counter_code' => $counterCode,
                        'location_name' => $invoice->location_name,
                        'event_type' => 'SALE',
                        'qty_delta' => -$pItem['total_base_units'],
                        'reference_type' => 'INVOICE',
                        'reference_id' => (string)$invoice->id,
                        'is_reconciled_negative' => $pItem['is_negative'],
                        'balance_after' => $pItem['batch_ref']->stock_qty,
                        // Per line, not per batch: one bill may sell a batch on two lines.
                        'idempotency_key' => $externalId ? "stk_{$externalId}_{$pItem['batch_ref']->id}_{$cIdx}" : null,
                    ]);
                }

                // EXP-02: income ledgers and the shares they attribute to these goods lines.
                // Nothing here touches stock; the invoice totals already carry this money.
                if ($engineCharges !== []) {
                    $chargeService->post(
                        $invoice,
                        $engineCharges,
                        $engineLines,
                        $taxDoc,
                        $itemIdsByLine,
                        $request->user()?->id
                    );
                }

                // Redeem gift card tenders atomically with the sale
                if ($giftCardPortion > 0) {
                    $giftCardService = app(\App\Services\Payments\GiftCardService::class);
                    foreach ($paymentLines as $pLine) {
                        if (empty($pLine['is_gift_card'])) continue;
                        $code = $pLine['extra_fields']['gift_card_code'] ?? $pLine['reference_no'] ?? '';
                        $giftCardService->redeem(
                            $storeId,
                            (string) $code,
                            (float) $pLine['amount'],
                            $invoice->id,
                            'invoice',
                            (string) $invoice->id,
                            $request->user()?->id
                        );
                    }
                }

                // Insert Invoice Payments
                foreach ($paymentLines as $pLine) {
                    InvoicePayment::create([
                        'store_id' => $storeId,
                        'invoice_id' => $invoice->id,
                        'counter_id' => $counterId,
                        'counter_code' => $counterCode,
                        'payment_mode' => $pLine['mode'],
                        'amount' => $pLine['amount'],
                        'tendered_amount' => $pLine['tendered_amount'],
                        'change_amount' => $pLine['change_amount'],
                        'reference_no' => $pLine['reference_no'],
                        'status' => $pLine['status'],
                        'extra_fields' => $pLine['extra_fields'],
                        'notes' => $pLine['notes'],
                        'received_by' => $request->user()?->name ?? ($counter ? 'Counter ' . $counterCode : AdminWebSession::COUNTER_NAME),
                    ]);
                }

                // If Credit portion exists, update party current_balance
                // Wallet spends the credit the balance was holding, so it moves the same way.
                $owed = $creditPortion + $settlement['wallet'];
                if ($owed > 0 && $party) {
                    $party->increment('current_balance', $owed);
                }

                // AUD-02: a sale that leaves a shelf negative or gives away most of the
                // line's value is the owner's business whether or not the drawer is open.
                $alerts = app(OperationalAlertService::class);
                $alerts->negativeStockOnInvoice($invoice, $storeId);
                $alerts->largeDiscountOnInvoice($invoice, $storeId);

                // Update active Counter Shift if open: physical cash vs digital sales
                if ($counterId) {
                    $activeShift = CounterShift::where('counter_id', $counterId)
                        ->where('status', 'open')
                        ->latest('id')
                        ->first();

                    if ($activeShift) {
                        if ($cashPortion > 0) {
                            $activeShift->increment('cash_sales', $cashPortion);
                        }
                        if ($digitalPortion > 0) {
                            $activeShift->increment('digital_sales', $digitalPortion);
                        }
                    }
                }

                // Live notices are broadcast after commit via BroadcastsStoreNotice.

                AuditLog::log(
                    'invoice_create_authoritative',
                    'Invoice',
                    (string)$invoice->id,
                    null,
                    ['invoice_number' => $invoice->invoice_number, 'grand_total' => $invoice->grand_total],
                    $storeId
                );

                return [
                    'invoice' => $invoice->load(['items', 'payments', 'charges.allocations', 'customer']),
                    'affected_batches' => $affectedBatchStockUpdates,
                ];
            });

            $invoice = $result['invoice'];

            // ONL-004: the idempotency ledger points at the bill it numbered, so
            // a status read after a lost response finds this document.
            $request->attributes->set('written_document', [
                'document_table' => 'invoices',
                'document_id' => (int) $invoice->id,
                'document_number' => (string) $invoice->invoice_number,
            ]);

            app(WebhookOutboxService::class)->enqueue(
                'invoice.created',
                [
                    'id' => $invoice->id,
                    'invoice_number' => $invoice->invoice_number,
                    'grand_total' => (float) $invoice->grand_total,
                    'customer_id' => $invoice->customer_id,
                    'customer_name' => $invoice->customer_name,
                    'payment_mode' => $invoice->payment_mode,
                    'counter_code' => $invoice->counter_code,
                    'invoice_date' => optional($invoice->created_at)->toIso8601String(),
                ],
                $storeId,
                'invoice',
                (string) $invoice->id
            );

            return response()->json([
                'success' => true,
                'invoice' => $result['invoice'],
                'affected_batches' => $result['affected_batches'],
                'message' => 'Invoice created and confirmed authoritatively by server.',
            ], 201);
        } catch (BusinessRuleException $e) {
            return $e->render();
        } catch (\DomainException $e) {
            return response()->json([
                'success' => false,
                'error' => $e->getMessage(),
            ], 422);
        } catch (\Illuminate\Validation\ValidationException $e) {
            // A refused ledger is the operator's to fix (wrong direction, foreign head, an
            // all-credit bill), so it must reach the till as a 422 with field messages.
            throw $e;
        } catch (\Throwable $e) {
            // The retry middleware replaces a 500's body, so the log is the only place the cause survives.
            report($e);

            return response()->json([
                'success' => false,
                'error' => 'Server transaction failure: ' . $e->getMessage(),
            ], 500);
        }
    }

    public function show(Request $request, string $id): JsonResponse
    {
        $invoice = $this->findStoreInvoice($request, $id, ['items', 'payments', 'charges.allocations', 'customer']);
        app(ComplianceService::class)->decorate($invoice);
        $invoice->decorateInterStore();
        $invoice->setAttribute('history', $this->editTrail($invoice));

        // A bill line stores no HSN of its own, so a reprint takes it from the product.
        $hsn = \App\Models\Product::where('store_id', $invoice->store_id)
            ->whereIn('id', $invoice->items->pluck('product_id')->filter())
            ->pluck('hsn_sac_code', 'id');
        $invoice->items->each(fn ($item) => $item->setAttribute('hsn_code', $hsn[$item->product_id] ?? null));

        return response()->json($invoice);
    }

    /**
     * T3.3 (ONL-002): the trail of who changed this bill, in the order the store filed
     * it. The till used to keep this as `edit_history` on its own cached row, so the
     * record of a revision existed only on the machine that pressed the key. The
     * revision and the void are the server's writes now, so the server keeps their
     * trail and hands it back with the bill.
     */
    private function editTrail(Invoice $invoice): array
    {
        $rows = AuditLog::query()
            ->where('store_id', $invoice->store_id)
            ->where('entity_type', 'Invoice')
            ->where('entity_id', (string) $invoice->id)
            ->whereIn('action', ['invoice_revised', 'invoice_cancelled'])
            ->orderBy('created_at')
            ->orderBy('id')
            ->limit(50)
            ->with('user:id,name')
            ->get();

        $counterIds = $rows->flatMap(fn (AuditLog $row) => [
            $row->new_values['counter_id'] ?? null,
            $row->new_values['cancelled_on_counter_id'] ?? null,
        ])->filter()->map(fn ($id) => (int) $id)->unique()->all();

        $counterCodes = Counter::query()
            ->whereIn('id', $counterIds)
            ->pluck('counter_code', 'id');

        return $rows->map(function (AuditLog $row) use ($invoice, $counterCodes): array {
            $new = (array) ($row->new_values ?? []);
            $old = (array) ($row->old_values ?? []);
            $isCancel = $row->action === 'invoice_cancelled';
            $counterId = isset($new['counter_id']) ? (int) $new['counter_id'] : null;
            $cancelledOn = isset($new['cancelled_on_counter_id']) ? (int) $new['cancelled_on_counter_id'] : null;

            return [
                'action' => $isCancel ? 'cancelled' : 'revised',
                'at' => $row->created_at ? $row->created_at->toIso8601String() : null,
                'actor' => $new['operator'] ?? $new['approved_by_name'] ?? $row->user?->name ?? null,
                'reason' => $new['reason'] ?? null,
                'summary' => $new['summary'] ?? null,
                'old_total' => array_key_exists('grand_total', $old) ? (float) $old['grand_total'] : null,
                'new_total' => array_key_exists('grand_total', $new)
                    ? (float) $new['grand_total']
                    : ($isCancel ? 0.0 : null),
                'counter_code' => $counterCodes[$counterId] ?? $counterCodes[$cancelledOn] ?? $invoice->counter_code,
                'approval_id' => isset($new['approval_id']) ? (string) $new['approval_id'] : null,
                'approval_mode' => $new['approval_mode'] ?? null,
            ];
        })->all();
    }

    /**
     * ONL-001 — revise a bill the till filed. The server owns the money: it re-prices
     * the lines it is sent, moves only the stock that differs, keeps the number and the
     * date it issued, and answers with the bill as filed.
     */
    public function update(Request $request, string $id): JsonResponse
    {
        $invoice = $this->findStoreInvoice($request, $id, ['items']);

        if (strcasecmp((string) $invoice->status, 'cancelled') === 0) {
            throw ValidationException::withMessages([
                'status' => ['A cancelled bill cannot be revised. Raise a new bill instead.'],
            ]);
        }

        $validated = $request->validate([
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'nullable',
            'items.*.product_name' => 'required|string|max:255',
            'items.*.qty' => 'required|numeric|min:0',
            'items.*.unit_price' => 'required|numeric|min:0',
            'customer_name' => 'nullable|string|max:255',
            'customer_phone' => 'nullable|string|max:30',
            'customer_gstin' => 'nullable|string|max:20',
            'payment_mode' => 'nullable|string|max:40',
            'notes' => 'nullable|string|max:2000',
            // T3.3: why the operator revised the bill. The store keeps it in the trail.
            'reason' => 'nullable|string|max:500',
            'operator' => 'nullable|string|max:100',
            'charges' => 'nullable|array',
            'payments' => 'nullable|array',
            'approval_token' => 'nullable|string|max:191',
            'pharmacist_id' => 'nullable',
            'pharmacist_pin' => 'nullable|string|max:64',
        ]);

        $storeId = $this->resolveStoreId($request);
        $counter = $this->resolveBillingCounter($request, $storeId, $invoice->counter_code, false);

        // The shape is checked, but the lines that go to the pricing engine are the ones the till
        // sent: batch, tax rate, pack split and line totals are what re-price a bill and move the
        // right shelf, and a validated array would have dropped every field it has no rule for.
        $lines = array_values(array_filter((array) $request->input('items', []), 'is_array'));
        $payments = array_key_exists('payments', $validated)
            ? array_values(array_filter((array) $request->input('payments', []), 'is_array'))
            : null;
        $charges = array_key_exists('charges', $validated)
            ? array_values(array_filter((array) $request->input('charges', []), 'is_array'))
            : null;

        // PHR-004: the stamp a bill was sold under still answers for the lines it
        // already carried. Only a restricted drug the revision newly brings onto the
        // bill needs the pharmacist again.
        $alreadyOnBill = $invoice->items
            ->pluck('product_id')
            ->filter()
            ->map(fn ($productId): int => (int) $productId)
            ->all();
        $newlyRestricted = array_values(array_filter(
            RestrictedDrugResolver::forLines($storeId, $lines),
            fn (array $line): bool => !in_array((int) ($line['product_id'] ?? 0), $alreadyOnBill, true)
        ));
        $pharmacist = PharmacistGate::require(
            $storeId,
            $counter?->id,
            $newlyRestricted,
            $validated['pharmacist_id'] ?? null,
            $validated['pharmacist_pin'] ?? null,
            'revision',
            $invoice
        );

        // PRF-003/Q9: a profile that deferred this edit is settled against the bill the
        // grant names before the revision is applied — a spent grant is the cost of an
        // edit that then fails, never an edit that went unapproved.
        $required = (array) $request->attributes->get('counter_approvals_required', []);
        $editGrant = null;

        // The till's Edit Bill dialog mints a grant for this bill, not a threshold grant.
        if (isset($required['invoice.edit'])) {
            try {
                $editGrant = app(\App\Services\Sales\InvoiceApprovalService::class)->consume(
                    $invoice,
                    'edit',
                    $validated['approval_token'] ?? null,
                    $request->user()?->id
                );
                unset($required['invoice.edit']);
            } catch (BusinessRuleException) {
                // Not an edit grant; the threshold rules below decide.
            }
        }

        $approval = app(\App\Services\Counter\ApprovalService::class)->settle(
            $required,
            $validated['approval_token'] ?? null,
            $storeId,
            $counter?->id,
            \App\Services\Counter\ApprovalService::DOCUMENT_INVOICE,
            $invoice->external_id ?: (string) $invoice->id,
            (int) $invoice->id
        ) ?? $editGrant;

        // Only what the operator changed travels; everything else keeps the value the
        // server filed. The document number is never part of an edit.
        $beforeTotal = (float) $invoice->grand_total;
        $beforeLines = $invoice->items->count();
        $rev = $invoice->toArray();
        unset($rev['id'], $rev['items'], $rev['payments'], $rev['charges'], $rev['customer']);
        $rev = array_merge($rev, $request->all());
        unset(
            $rev['id'],
            $rev['invoice_number'],
            $rev['document_number'],
            $rev['approval_token'],
            // The reason belongs to the trail, not to a column of the bill.
            $rev['reason'],
            $rev['operator'],
            $rev['pharmacist_id'],
            $rev['pharmacist_pin']
        );
        $rev['external_id'] = $invoice->external_id ?: (string) $invoice->id;
        $rev['module_key'] = $invoice->module_key ?: 'invoice';
        $rev['items'] = $lines;
        if ($payments !== null) {
            $rev['payments'] = $payments;
        }
        if ($charges !== null) {
            $rev['charges'] = $charges;
        }

        $revised = app(SyncController::class)->upsertSingleInvoice($request, $rev);

        // T3.3: the revision is filed, so the store records what it changed — the money
        // before and after as the server priced them, who approved, and why.
        AuditLog::log(
            'invoice_revised',
            'Invoice',
            (string) $revised->id,
            ['grand_total' => $beforeTotal, 'items_count' => $beforeLines],
            [
                'grand_total' => (float) $revised->grand_total,
                'items_count' => InvoiceItem::where('invoice_id', $revised->id)->count(),
                'reason' => trim((string) ($validated['reason'] ?? '')) ?: null,
                'summary' => sprintf(
                    '%d line(s) filed. Total changed from ₹%.2f to ₹%.2f',
                    InvoiceItem::where('invoice_id', $revised->id)->count(),
                    $beforeTotal,
                    (float) $revised->grand_total
                ),
                'counter_id' => $counter?->id,
                'counter_code' => $counter?->counter_code ?? AdminWebSession::COUNTER_CODE,
                'operator' => trim((string) ($validated['operator'] ?? '')) ?: null,
                'approval_id' => $approval?->id,
                'approval_mode' => $approval?->mode,
                'approved_by_name' => $approval?->approved_by_name,
            ],
            $storeId,
            $request->user()?->id
        );

        if ($pharmacist !== null) {
            PharmacistGate::record(
                $storeId,
                $counter?->id,
                PharmacistGate::DOCUMENT_SALE,
                (string) $revised->id,
                (string) $revised->invoice_number,
                $pharmacist,
                $newlyRestricted,
                'Bill revised at the till'
            );
        }

        return response()->json([
            'success' => true,
            'invoice' => $revised->fresh(['items', 'payments', 'charges.allocations', 'customer']),
        ]);
    }

    /**
     * Authoritative Invoice Cancellation:
     * - Restores batch stock and product stock atomically
     * - Records reversal in StockLedgerEntry
     * - Broadcasts stock updates via SSE
     */
    public function cancel(Request $request, string $id): JsonResponse
    {
        // The till names a bill by the key it minted, the panel by the numeric row; the
        // document comes back with the money and the ledgers on it so the till caches what
        // the cancellation actually did.
        $invoice = $this->findStoreInvoice($request, $id, ['items', 'payments', 'charges.allocations']);

        if ($invoice->status === 'cancelled') {
            return response()->json([
                'success' => true,
                'status' => 'cancelled',
                'message' => 'Invoice was already cancelled.',
                // The till renders the document it asked about, not a success with no name.
                'invoice' => $invoice->load(['items', 'payments', 'charges.allocations']),
            ]);
        }

        $validated = $request->validate([
            'reason' => 'nullable|string|max:1000',
            // T3.3: the cashier at the keyboard, named by the counter filing the void.
            'operator' => 'nullable|string|max:100',
            'approval_token' => 'nullable|string|max:191',
            'pharmacist_id' => 'nullable',
            'pharmacist_pin' => 'nullable|string|max:64',
        ]);

        $reason = $validated['reason'] ?? 'Cancelled by operator';

        // PHR-004: taking a restricted bill off the book takes the pharmacist's
        // registration with it. The bill keeps the stamp it was sold under —
        // only the confirmation of the void is written here.
        $restrictedItems = RestrictedDrugResolver::forInvoice($invoice);
        $pharmacist = PharmacistGate::require(
            (int) $invoice->store_id,
            $invoice->counter_id !== null ? (int) $invoice->counter_id : null,
            $restrictedItems,
            $validated['pharmacist_id'] ?? null,
            $validated['pharmacist_pin'] ?? null,
            'cancellation',
            $invoice
        );

        // G12: the day guard and the approver's grant are both enforced inside the
        // cancellation service so the offline sync path cannot bypass them.
        app(\App\Services\Sales\InvoiceCancellationService::class)->cancel(
            $invoice,
            $reason,
            $request->user()?->id,
            $validated['approval_token'] ?? null,
            trim((string) ($validated['operator'] ?? '')) ?: null
        );

        if ($pharmacist !== null) {
            PharmacistGate::record(
                (int) $invoice->store_id,
                $invoice->counter_id !== null ? (int) $invoice->counter_id : null,
                PharmacistGate::DOCUMENT_CANCEL,
                (string) $invoice->id,
                (string) $invoice->invoice_number,
                $pharmacist,
                $restrictedItems,
                $reason
            );
        }

        return response()->json([
            'success' => true,
            'status' => 'cancelled',
            'message' => "Invoice #{$invoice->invoice_number} cancelled and batch stock restored.",
            'invoice' => $invoice->fresh(['items', 'payments', 'charges.allocations']),
        ]);
    }
}
