<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\AuditLog;
use App\Models\CreditControlSetting;
use App\Models\CreditControlSettingVersion;
use App\Models\CreditNotificationLog;
use App\Models\CreditOverride;
use App\Models\CustomerPayment;
use App\Models\Invoice;
use App\Models\Notification;
use App\Models\OrganizationCreditSetting;
use App\Models\Party;
use App\Models\Store;
use App\Services\Credit\CreditControlService;
use App\Services\Credit\CreditNotificationService;
use App\Services\Parties\PartyStatementService;
use App\Services\StoreClock;
use App\Support\RequestTenant;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;

class AdminCreditControlController extends Controller
{
    public function __construct(
        private readonly CreditControlService $credit,
        private readonly PartyStatementService $statements
    ) {
    }

    public function getSettings(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $effective = $this->credit->effectiveSettings($store);
        $versions = CreditControlSettingVersion::where('store_id', $storeId)
            ->orderByDesc('version')
            ->limit(25)
            ->get();

        return response()->json([
            'settings' => $effective,
            'versions' => $versions,
        ]);
    }

    public function updateSettings(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $actor = $request->user();

        $validated = $request->validate([
            'credit_control_enabled' => 'nullable|boolean',
            'default_credit_days' => 'nullable|integer|min:0|max:3650',
            'default_grace_days' => 'nullable|integer|min:0|max:365',
            'block_after_grace' => 'nullable|boolean',
            'block_scope' => 'nullable|in:credit_sales_only,all_sales',
            'min_overdue_amount' => 'nullable|numeric|min:0',
            'allow_override' => 'nullable|boolean',
            'override_approver_roles' => 'nullable|array',
            'override_reason_required' => 'nullable|boolean',
            'override_max_extension_days' => 'nullable|integer|min:1|max:365',
            'reminder_days_before' => 'nullable|array',
            'notify_on_due_date' => 'nullable|boolean',
            'notify_on_grace_start' => 'nullable|boolean',
            'final_notice_days_before_block' => 'nullable|integer|min:0|max:90',
            'daily_check_time' => 'nullable|string|max:5',
            'channels' => 'nullable|array',
            'recipient_user_ids' => 'nullable|array',
            'quiet_hours_start' => 'nullable|string|max:5',
            'quiet_hours_end' => 'nullable|string|max:5',
            'digest_mode' => 'nullable|boolean',
            'escalation_after_hours' => 'nullable|integer|min:1|max:168',
            'customer_reminders_enabled' => 'nullable|boolean',
            'customer_templates' => 'nullable|array',
            'enforcement_start_date' => 'nullable|date',
            'use_org_defaults' => 'nullable|boolean',
            'reason' => 'nullable|string|max:500',
        ]);

        $reason = $validated['reason'] ?? null;
        unset($validated['reason']);

        $org = $this->credit->organizationSettingForStore($store);
        $lockedFields = $org?->locked_fields ?? [];
        $isOwner = $actor && in_array($actor->role, ['store_owner', 'super_admin'], true);

        if (!$isOwner && is_array($lockedFields) && $lockedFields !== []) {
            foreach ($validated as $field => $val) {
                if (in_array($field, $lockedFields, true)) {
                    return response()->json([
                        'success' => false,
                        'code' => 'SETTING_LOCKED_BY_OWNER',
                        'error' => "Setting '{$field}' is locked by the organization owner.",
                    ], 403);
                }
            }
        }

        $row = CreditControlSetting::firstOrNew(['store_id' => $storeId]);
        $oldValues = $row->exists ? $row->toArray() : CreditControlSetting::defaultAttributes();

        $defaults = CreditControlSetting::defaultAttributes();
        foreach ($defaults as $k => $v) {
            if (!$row->exists && !array_key_exists($k, $validated)) {
                $row->{$k} = $v;
            }
        }
        $row->fill($validated);
        $row->version = $row->exists ? ((int) $row->version + 1) : 1;
        $row->save();

        CreditControlSettingVersion::create([
            'store_id' => $storeId,
            'version' => $row->version,
            'snapshot' => $row->toArray(),
            'locked_fields' => $lockedFields,
            'changed_by' => $actor?->id,
            'reason' => $reason,
            'created_at' => now(),
        ]);

        AuditLog::create([
            'store_id' => $storeId,
            'user_id' => $actor?->id,
            'action' => 'credit_settings_updated',
            'entity_type' => 'credit_control_settings',
            'entity_id' => $row->id,
            'old_values' => $oldValues,
            'new_values' => array_merge($validated, ['version' => $row->version, 'reason' => $reason]),
        ]);

        $this->credit->recalculateStoreStatuses($store);

        return response()->json([
            'success' => true,
            'settings' => $this->credit->effectiveSettings($store),
        ]);
    }

    public function previewSettings(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $current = $this->credit->effectiveSettings($store);
        $candidate = array_merge($current, $request->all());

        $counts = $this->credit->recalculateStoreStatuses($store, null, $candidate, false);

        return response()->json([
            'counts' => $counts,
        ]);
    }

    public function getOrgSettings(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $org = $this->credit->organizationSettingForStore($store);

        return response()->json([
            'org_setting' => $org ?? [
                'settings' => CreditControlSetting::defaultAttributes(),
                'locked_fields' => [],
                'version' => 0,
            ],
        ]);
    }

    public function updateOrgSettings(Request $request): JsonResponse
    {
        $actor = $request->user();
        if (!$actor || !in_array($actor->role, ['store_owner', 'super_admin'], true)) {
            return response()->json([
                'success' => false,
                'code' => 'OWNER_REQUIRED',
                'error' => 'Only the store owner can modify organization credit defaults or locks.',
            ], 403);
        }

        $storeId = RequestTenant::requireStoreId($request);
        $validated = $request->validate([
            'settings' => 'required|array',
            'locked_fields' => 'nullable|array',
            'reason' => 'nullable|string|max:500',
        ]);

        $org = OrganizationCreditSetting::firstOrNew(['owner_user_id' => $actor->id]);
        $merged = array_merge(
            $org->exists && is_array($org->settings) ? $org->settings : CreditControlSetting::defaultAttributes(),
            $validated['settings']
        );
        $org->settings = $merged;
        $org->locked_fields = $validated['locked_fields'] ?? ($org->locked_fields ?? []);
        $org->version = $org->exists ? ((int) $org->version + 1) : 1;
        $org->updated_by = $actor->id;
        $org->save();

        CreditControlSettingVersion::create([
            'owner_user_id' => $actor->id,
            'version' => $org->version,
            'snapshot' => $org->settings,
            'locked_fields' => $org->locked_fields,
            'changed_by' => $actor->id,
            'reason' => $validated['reason'] ?? null,
            'created_at' => now(),
        ]);

        AuditLog::create([
            'store_id' => $storeId,
            'user_id' => $actor->id,
            'action' => 'org_credit_settings_updated',
            'entity_type' => 'organization_credit_settings',
            'entity_id' => $org->id,
            'new_values' => [
                'settings' => $org->settings,
                'locked_fields' => $org->locked_fields,
                'version' => $org->version,
                'reason' => $validated['reason'] ?? null,
            ],
        ]);

        return response()->json([
            'success' => true,
            'org_setting' => $org,
        ]);
    }

    public function dashboard(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $today = StoreClock::today($store);
        $todayStr = $today->toDateString();

        $statusCounts = DB::table('parties')
            ->where('store_id', $storeId)
            ->where('type', 'customer')
            ->groupBy('credit_status')
            ->selectRaw('credit_status, COUNT(*) as cnt')
            ->pluck('cnt', 'credit_status');

        $aging = $this->credit->agingBuckets($storeId, $today);

        $overdueInvoices = DB::table('invoices as i')
            ->leftJoin('parties as c', 'c.id', '=', 'i.customer_id')
            ->where('i.store_id', $storeId)
            ->where('i.module_key', 'invoice')
            ->where(fn ($q) => $q->where('i.status', '!=', 'cancelled')->orWhereNull('i.status'))
            ->whereNotNull('i.due_date')
            ->whereDate('i.due_date', '<', $todayStr)
            ->whereRaw('(COALESCE(i.grand_total, 0) - COALESCE(i.paid_amount, 0)) > 0.005')
            ->orderBy('i.due_date')
            ->limit(100)
            ->get([
                'i.id', 'i.invoice_number', 'i.invoice_date', 'i.due_date', 'i.customer_id',
                'i.customer_name', 'i.grand_total', 'i.paid_amount', 'c.credit_status',
            ]);

        $upcomingDues = DB::table('invoices as i')
            ->where('i.store_id', $storeId)
            ->where('i.module_key', 'invoice')
            ->where(fn ($q) => $q->where('i.status', '!=', 'cancelled')->orWhereNull('i.status'))
            ->whereNotNull('i.due_date')
            ->whereDate('i.due_date', '>=', $todayStr)
            ->whereDate('i.due_date', '<=', $today->copy()->addDays(7)->toDateString())
            ->whereRaw('(COALESCE(i.grand_total, 0) - COALESCE(i.paid_amount, 0)) > 0.005')
            ->orderBy('i.due_date')
            ->limit(100)
            ->get(['i.id', 'i.invoice_number', 'i.invoice_date', 'i.due_date', 'i.customer_id', 'i.customer_name', 'i.grand_total', 'i.paid_amount']);

        $blockedCustomers = Party::where('store_id', $storeId)
            ->where('type', 'customer')
            ->where('credit_status', 'blocked')
            ->orderByDesc('current_balance')
            ->limit(100)
            ->get(['id', 'name', 'phone', 'current_balance', 'credit_limit', 'credit_hold', 'credit_hold_reason', 'credit_status']);

        $overrides = CreditOverride::with('customer:id,name,phone')
            ->where('store_id', $storeId)
            ->orderByDesc('created_at')
            ->limit(50)
            ->get();

        $notifications = Notification::where('store_id', $storeId)
            ->where('type', 'like', 'credit_%')
            ->orderByDesc('created_at')
            ->limit(50)
            ->get();

        return response()->json([
            'status_counts' => [
                'ok' => (int) ($statusCounts['ok'] ?? 0),
                'due_soon' => (int) ($statusCounts['due_soon'] ?? 0),
                'overdue_in_grace' => (int) ($statusCounts['overdue_in_grace'] ?? 0),
                'blocked' => (int) ($statusCounts['blocked'] ?? 0),
            ],
            'aging' => $aging,
            'overdue_invoices' => $overdueInvoices,
            'upcoming_dues' => $upcomingDues,
            'blocked_customers' => $blockedCustomers,
            'overrides' => $overrides,
            'notifications' => $notifications,
        ]);
    }

    public function customerProfile(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $customer = Party::where('store_id', $storeId)->where('type', 'customer')->findOrFail($id);

        $eval = $this->credit->evaluateCustomer($store, $customer);
        $unpaidInvoices = Invoice::where('store_id', $storeId)
            ->where('customer_id', $customer->id)
            ->where('module_key', 'invoice')
            ->where(fn ($q) => $q->where('status', '!=', 'cancelled')->orWhereNull('status'))
            ->whereRaw('(COALESCE(grand_total, 0) - COALESCE(paid_amount, 0)) > 0.005')
            ->orderBy('due_date')
            ->get();

        $payments = CustomerPayment::where('store_id', $storeId)
            ->where('customer_id', $customer->id)
            ->orderByDesc('payment_date')
            ->limit(50)
            ->get();

        $overrides = CreditOverride::where('store_id', $storeId)
            ->where('customer_id', $customer->id)
            ->orderByDesc('created_at')
            ->limit(25)
            ->get();

        return response()->json([
            'customer' => $customer,
            'credit_status' => $eval,
            'unpaid_invoices' => $unpaidInvoices,
            'payment_history' => $payments,
            'overrides' => $overrides,
            'statement' => $this->statements->statement($customer),
        ]);
    }

    public function updateCustomerProfile(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $customer = Party::where('store_id', $storeId)->where('type', 'customer')->findOrFail($id);

        $validated = $request->validate([
            'credit_limit' => 'nullable|numeric|min:0',
            'credit_days' => 'nullable|integer|min:0|max:3650',
            'grace_days' => 'nullable|integer|min:0|max:365',
            'never_block' => 'nullable|boolean',
            'reminder_consent' => 'nullable|boolean',
            'reminder_consent_channel' => 'nullable|in:sms,whatsapp,email',
        ]);

        $old = $customer->only(['credit_limit', 'credit_days', 'grace_days', 'never_block', 'reminder_consent', 'reminder_consent_channel']);

        if (array_key_exists('reminder_consent', $validated)) {
            $validated['reminder_consent_at'] = $validated['reminder_consent'] ? now() : null;
            $validated['reminder_consent_by'] = $validated['reminder_consent'] ? $request->user()?->id : null;
        }

        $customer->update($validated);
        $eval = $this->credit->recalculateCustomerStatus($store, $customer);

        AuditLog::create([
            'store_id' => $storeId,
            'user_id' => $request->user()?->id,
            'action' => 'customer_credit_profile_updated',
            'entity_type' => 'party',
            'entity_id' => $customer->id,
            'old_values' => $old,
            'new_values' => $validated,
        ]);

        return response()->json([
            'success' => true,
            'customer' => $customer->fresh(),
            'credit_status' => $eval,
        ]);
    }

    public function holdCustomer(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $customer = Party::where('store_id', $storeId)->where('type', 'customer')->findOrFail($id);

        $validated = $request->validate([
            'reason' => 'required|string|min:2|max:500',
        ]);

        $customer->update([
            'credit_hold' => true,
            'credit_hold_reason' => $validated['reason'],
            'credit_hold_at' => now(),
            'credit_hold_by' => $request->user()?->id,
        ]);

        $eval = $this->credit->recalculateCustomerStatus($store, $customer);

        AuditLog::create([
            'store_id' => $storeId,
            'user_id' => $request->user()?->id,
            'action' => 'customer_credit_hold',
            'entity_type' => 'party',
            'entity_id' => $customer->id,
            'new_values' => ['reason' => $validated['reason']],
        ]);

        return response()->json(['success' => true, 'customer' => $customer->fresh(), 'credit_status' => $eval]);
    }

    public function unholdCustomer(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $customer = Party::where('store_id', $storeId)->where('type', 'customer')->findOrFail($id);

        $validated = $request->validate([
            'reason' => 'required|string|min:2|max:500',
        ]);

        $customer->update([
            'credit_hold' => false,
            'credit_hold_reason' => null,
        ]);

        $eval = $this->credit->recalculateCustomerStatus($store, $customer);

        AuditLog::create([
            'store_id' => $storeId,
            'user_id' => $request->user()?->id,
            'action' => 'customer_credit_release',
            'entity_type' => 'party',
            'entity_id' => $customer->id,
            'new_values' => ['reason' => $validated['reason']],
        ]);

        return response()->json(['success' => true, 'customer' => $customer->fresh(), 'credit_status' => $eval]);
    }

    public function revokeOverride(Request $request, string $id): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $override = CreditOverride::where('store_id', $storeId)->findOrFail($id);

        $override->update([
            'status' => 'revoked',
            'revoked_by' => $request->user()?->id,
            'revoked_at' => now(),
        ]);

        if ($override->customer) {
            $this->credit->recalculateCustomerStatus($store, $override->customer);
        }

        return response()->json(['success' => true, 'override' => $override->fresh()]);
    }

    public function reports(Request $request, string $type): JsonResponse|Response
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $today = StoreClock::today($store);
        $todayStr = $today->toDateString();

        $rows = match ($type) {
            'aging' => $this->credit->agingBuckets($storeId, $today)['rows'],
            'overdue' => DB::table('invoices as i')
                ->where('i.store_id', $storeId)
                ->where('i.module_key', 'invoice')
                ->where(fn ($q) => $q->where('i.status', '!=', 'cancelled')->orWhereNull('i.status'))
                ->whereNotNull('i.due_date')
                ->whereDate('i.due_date', '<', $todayStr)
                ->whereRaw('(COALESCE(i.grand_total, 0) - COALESCE(i.paid_amount, 0)) > 0.005')
                ->orderBy('i.due_date')
                ->get(['i.invoice_number', 'i.invoice_date', 'i.due_date', 'i.customer_name', 'i.grand_total', 'i.paid_amount'])
                ->map(fn ($r) => (array) $r)
                ->all(),
            'blocks-overrides' => CreditOverride::with('customer:id,name')
                ->where('store_id', $storeId)
                ->orderByDesc('created_at')
                ->get()
                ->map(fn ($o) => [
                    'id' => $o->id,
                    'customer' => $o->customer?->name ?? '-',
                    'type' => $o->override_type,
                    'approver' => $o->approver_name,
                    'status' => $o->status,
                    'valid_until' => $o->valid_until?->toDateString(),
                    'invoice_number' => $o->invoice_number,
                    'overdue_amount' => (float) $o->overdue_amount_at_override,
                    'reason' => $o->reason,
                ])
                ->all(),
            'reminders' => CreditNotificationLog::where('store_id', $storeId)
                ->orderByDesc('created_at')
                ->limit(500)
                ->get()
                ->map(fn ($l) => $l->toArray())
                ->all(),
            'collection-efficiency' => $this->collectionEfficiencyRows($storeId),
            default => abort(404, 'Unknown credit report type.'),
        };

        if ($request->query('format') === 'csv') {
            $csv = $this->toCsv($rows);
            return response($csv, 200, [
                'Content-Type' => 'text/csv; charset=utf-8',
                'Content-Disposition' => "attachment; filename=\"credit-{$type}.csv\"",
            ]);
        }

        return response()->json(['type' => $type, 'rows' => $rows]);
    }

    public function runSweep(Request $request): JsonResponse
    {
        $storeId = RequestTenant::requireStoreId($request);
        $store = Store::findOrFail($storeId);
        $result = app(CreditNotificationService::class)->sweepStore($store);

        return response()->json(['success' => true, 'summary' => $result]);
    }

    private function collectionEfficiencyRows(int $storeId): array
    {
        $billed = (float) DB::table('invoices')
            ->where('store_id', $storeId)
            ->where('module_key', 'invoice')
            ->where(fn ($q) => $q->where('status', '!=', 'cancelled')->orWhereNull('status'))
            ->sum('grand_total');
        $collected = (float) DB::table('invoices')
            ->where('store_id', $storeId)
            ->where('module_key', 'invoice')
            ->where(fn ($q) => $q->where('status', '!=', 'cancelled')->orWhereNull('status'))
            ->sum('paid_amount');

        $pct = $billed > 0 ? round(($collected / $billed) * 100, 2) : 100.0;

        return [[
            'total_billed' => round($billed, 2),
            'total_collected' => round($collected, 2),
            'total_outstanding' => round(max(0, $billed - $collected), 2),
            'collection_efficiency_percent' => $pct,
        ]];
    }

    private function toCsv(array $rows): string
    {
        if ($rows === []) {
            return '';
        }
        $out = fopen('php://temp', 'r+');
        fputcsv($out, array_keys($rows[0]));
        foreach ($rows as $row) {
            fputcsv($out, array_map(fn ($v) => is_array($v) ? json_encode($v) : $v, $row));
        }
        rewind($out);
        $csv = stream_get_contents($out);
        fclose($out);

        return $csv ?: '';
    }
}
