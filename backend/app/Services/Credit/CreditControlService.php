<?php

namespace App\Services\Credit;

use App\Models\CreditControlSetting;
use App\Models\CreditOverride;
use App\Models\OrganizationCreditSetting;
use App\Models\Party;
use App\Models\PaymentAllocation;
use App\Models\Store;
use App\Models\User;
use App\Services\StoreClock;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Single server-side source of truth for credit period evaluation,
 * overdue/grace/block state, 6-bucket aging, and store-wide sweeps.
 */
class CreditControlService
{
    public const EPSILON = 0.005;
    public const RETURN_MODULE_KEYS = ['sales_return', 'credit_note'];

    /**
     * Resolve effective credit control settings for a store, merging organization
     * defaults where applicable and returning locked field names.
     *
     * @return array<string, mixed>
     */
    public function effectiveSettings(Store $store): array
    {
        $defaults = CreditControlSetting::defaultAttributes();
        $row = CreditControlSetting::where('store_id', $store->id)->first();
        $storeData = $row ? $row->toArray() : [];

        $org = $this->organizationSettingForStore($store);
        $orgSettings = $org?->settings ?? [];
        $lockedFields = $org?->locked_fields ?? [];

        $useOrg = $row ? (bool) $row->use_org_defaults : true;

        $effective = $defaults;
        if ($useOrg && is_array($orgSettings)) {
            foreach ($orgSettings as $k => $v) {
                if (array_key_exists($k, $effective)) {
                    $effective[$k] = $v;
                }
            }
        }

        foreach ($storeData as $k => $v) {
            if (array_key_exists($k, $effective) && $v !== null) {
                // Locked fields always defer to org defaults when org setting exists
                if (in_array($k, $lockedFields, true) && array_key_exists($k, $orgSettings)) {
                    $effective[$k] = $orgSettings[$k];
                } else {
                    $effective[$k] = $v;
                }
            }
        }

        $effective['locked_fields'] = array_values(array_unique(is_array($lockedFields) ? $lockedFields : []));
        $effective['version'] = $row ? (int) $row->version : 1;
        $effective['org_version'] = $org ? (int) $org->version : 0;

        return $effective;
    }

    public function organizationSettingForStore(Store $store): ?OrganizationCreditSetting
    {
        // Resolve store owner user if present; fall back to any owner-level org record
        $ownerId = User::where('store_id', $store->id)
            ->where('role', 'store_owner')
            ->orderBy('id')
            ->value('id');

        if ($ownerId) {
            $org = OrganizationCreditSetting::where('owner_user_id', $ownerId)->first();
            if ($org) {
                return $org;
            }
        }

        return OrganizationCreditSetting::orderBy('id')->first();
    }

    public function effectiveCreditDays(Store $store, ?Party $customer = null, ?array $settings = null): int
    {
        if ($customer !== null && $customer->credit_days !== null) {
            return max(0, (int) $customer->credit_days);
        }
        $settings ??= $this->effectiveSettings($store);

        return max(0, (int) ($settings['default_credit_days'] ?? 30));
    }

    public function effectiveGraceDays(Store $store, ?Party $customer = null, ?array $settings = null): int
    {
        if ($customer !== null && $customer->grace_days !== null) {
            return max(0, (int) $customer->grace_days);
        }
        $settings ??= $this->effectiveSettings($store);

        return max(0, (int) ($settings['default_grace_days'] ?? 15));
    }

    /**
     * Evaluate a single customer's credit status as of a calendar date in the store's timezone.
     *
     * @return array<string, mixed>
     */
    public function evaluateCustomer(
        Store $store,
        ?Party $customer,
        ?Carbon $asOf = null,
        ?array $settingsOverride = null
    ): array {
        $tz = StoreClock::timezone($store);
        $today = ($asOf ? $asOf->copy()->setTimezone($tz) : StoreClock::today($store))->startOfDay();
        $todayStr = $today->toDateString();
        $settings = $settingsOverride ?? $this->effectiveSettings($store);

        $enabled = (bool) ($settings['credit_control_enabled'] ?? false);
        $blockScope = (string) ($settings['block_scope'] ?? 'credit_sales_only');
        $minOverdue = round((float) ($settings['min_overdue_amount'] ?? 0), 2);
        $blockAfterGrace = (bool) ($settings['block_after_grace'] ?? true);

        if ($customer === null) {
            return [
                'credit_control_enabled' => $enabled,
                'is_walk_in' => true,
                'status' => 'ok',
                'credit_hold' => false,
                'never_block' => false,
                'block_scope' => $blockScope,
                'overdue_amount' => 0.0,
                'min_overdue_amount' => $minOverdue,
                'oldest_due_date' => null,
                'days_overdue' => 0,
                'grace_days_left' => null,
                'grace_ended_date' => null,
                'block_starts_on' => null,
                'active_override' => null,
                'overdue_invoices' => [],
                'credit_limit' => 0.0,
                'current_balance' => 0.0,
            ];
        }

        $graceDays = $this->effectiveGraceDays($store, $customer, $settings);
        $reminderWindow = $this->maxReminderWindow($settings);

        // Fetch open invoices for this customer
        $invoices = DB::table('invoices')
            ->where('store_id', $store->id)
            ->where('customer_id', $customer->id)
            ->where('module_key', 'invoice')
            ->where(fn ($q) => $q->where('status', '!=', 'cancelled')->orWhereNull('status'))
            ->whereRaw('(COALESCE(grand_total, 0) - COALESCE(paid_amount, 0)) > 0.005')
            ->orderBy('due_date')
            ->orderBy('invoice_date')
            ->orderBy('id')
            ->get(['id', 'invoice_number', 'invoice_date', 'due_date', 'grand_total', 'paid_amount']);

        $unallocatedCredit = $this->unallocatedCreditForCustomer($store->id, $customer->id);

        $overdueInvoices = [];
        $grossOverdue = 0.0;
        $hasDueSoon = false;
        $oldestDueDate = null;
        $maxDaysOverdue = 0;

        foreach ($invoices as $inv) {
            $unpaid = round(max(0.0, (float) $inv->grand_total - (float) $inv->paid_amount), 2);
            if ($unpaid <= self::EPSILON || !$inv->due_date) {
                continue;
            }
            $dueStr = substr((string) $inv->due_date, 0, 10);
            $due = Carbon::parse($dueStr, $tz)->startOfDay();

            if ($due->lt($today)) {
                $daysOverdue = (int) $due->diffInDays($today);
                $grossOverdue = round($grossOverdue + $unpaid, 2);
                if ($oldestDueDate === null || $dueStr < $oldestDueDate) {
                    $oldestDueDate = $dueStr;
                }
                if ($daysOverdue > $maxDaysOverdue) {
                    $maxDaysOverdue = $daysOverdue;
                }
                $overdueInvoices[] = [
                    'id' => (int) $inv->id,
                    'invoice_number' => (string) $inv->invoice_number,
                    'invoice_date' => substr((string) $inv->invoice_date, 0, 10),
                    'due_date' => $dueStr,
                    'grand_total' => round((float) $inv->grand_total, 2),
                    'unpaid_amount' => $unpaid,
                    'days_overdue' => $daysOverdue,
                ];
            } else {
                $daysUntilDue = (int) $today->diffInDays($due);
                if ($daysUntilDue <= $reminderWindow) {
                    $hasDueSoon = true;
                }
            }
        }

        $netOverdue = round(max(0.0, $grossOverdue - $unallocatedCredit), 2);

        $graceEndedDate = null;
        $blockStartsOn = null;
        $graceDaysLeft = null;

        if ($oldestDueDate !== null) {
            $oldestDue = Carbon::parse($oldestDueDate, $tz)->startOfDay();
            $graceEnd = $oldestDue->copy()->addDays($graceDays);
            $blockStart = $graceEnd->copy()->addDay();
            $graceEndedDate = $graceEnd->toDateString();
            $blockStartsOn = $blockStart->toDateString();
            $graceDaysLeft = $today->lte($graceEnd) ? (int) $today->diffInDays($graceEnd) : 0;
        }

        $activeOverride = $this->activeDateOverride($store->id, $customer->id, $todayStr);
        $enforcementActive = true;
        if (!empty($settings['enforcement_start_date'])) {
            $startStr = substr((string) $settings['enforcement_start_date'], 0, 10);
            if ($todayStr < $startStr) {
                $enforcementActive = false;
            }
        }

        $status = 'ok';
        if ($customer->credit_hold) {
            $status = 'blocked';
        } elseif ($enabled) {
            if ($netOverdue > $minOverdue + self::EPSILON && $oldestDueDate !== null) {
                $pastGrace = $blockStartsOn !== null && $todayStr >= $blockStartsOn;
                if ($pastGrace && $blockAfterGrace && $enforcementActive && !$customer->never_block && $activeOverride === null) {
                    $status = 'blocked';
                } else {
                    $status = 'overdue_in_grace';
                }
            } elseif ($hasDueSoon) {
                $status = 'due_soon';
            }
        }

        return [
            'credit_control_enabled' => $enabled,
            'is_walk_in' => false,
            'status' => $status,
            'credit_hold' => (bool) $customer->credit_hold,
            'credit_hold_reason' => $customer->credit_hold_reason,
            'never_block' => (bool) $customer->never_block,
            'block_scope' => $blockScope,
            'overdue_amount' => $netOverdue,
            'gross_overdue_amount' => $grossOverdue,
            'unallocated_credit' => $unallocatedCredit,
            'min_overdue_amount' => $minOverdue,
            'oldest_due_date' => $oldestDueDate,
            'days_overdue' => $maxDaysOverdue,
            'grace_days_left' => $graceDaysLeft,
            'grace_ended_date' => $graceEndedDate,
            'block_starts_on' => $blockStartsOn,
            'active_override' => $activeOverride,
            'overdue_invoices' => $overdueInvoices,
            'credit_limit' => round((float) $customer->credit_limit, 2),
            'current_balance' => round((float) $customer->current_balance, 2),
        ];
    }

    public function recalculateCustomerStatus(Store $store, Party $customer, ?Carbon $asOf = null): array
    {
        $eval = $this->evaluateCustomer($store, $customer, $asOf);
        $customer->forceFill([
            'credit_status' => $eval['status'],
            'credit_status_updated_at' => now(),
        ])->save();

        return $eval;
    }

    /**
     * Enforce credit period / credit hold rules at invoice commit or quotation conversion.
     *
     * @return CreditOverride|null Single-bill override to mark consumed after invoice save.
     */
    public function assertBillingAllowed(
        Store $store,
        ?Party $customer,
        float $creditPortion,
        ?int $overrideId = null,
        ?string $documentExternalId = null
    ): ?CreditOverride {
        if ($customer === null) {
            return null;
        }

        $eval = $this->evaluateCustomer($store, $customer);
        if ($eval['status'] !== 'blocked') {
            return null;
        }

        $blockScope = (string) ($eval['block_scope'] ?? 'credit_sales_only');
        if ($blockScope === 'credit_sales_only' && $creditPortion <= 0.001) {
            return null;
        }

        if ($overrideId !== null) {
            $override = CreditOverride::where('store_id', $store->id)
                ->where('customer_id', $customer->id)
                ->where('id', $overrideId)
                ->where('override_type', 'single_bill')
                ->where('status', 'active')
                ->first();

            if ($override && (!$override->document_external_id || !$documentExternalId || $override->document_external_id === $documentExternalId)) {
                return $override;
            }
        }

        $overdueFormatted = number_format((float) $eval['overdue_amount'], 2, '.', ',');
        $since = $eval['oldest_due_date'] ?? 'N/A';
        $graceEnded = $eval['grace_ended_date'] ?? 'N/A';

        $message = $eval['credit_hold']
            ? "Credit blocked: Customer is on manual credit hold" . ($eval['credit_hold_reason'] ? " ({$eval['credit_hold_reason']})" : '') . '.'
            : "Credit blocked: ₹{$overdueFormatted} overdue since {$since}; grace ended {$graceEnded}.";

        throw new \App\Exceptions\BusinessRuleException(
            'CREDIT_PERIOD_BLOCKED',
            $message,
            'CRD-006',
            null,
            'customer_id',
            'Receive overdue payment, obtain a manager override, or continue as cash-only.',
            \App\Exceptions\BusinessRuleException::STATUS_UNPROCESSABLE,
            [
                'overdue_amount' => $eval['overdue_amount'],
                'oldest_due_date' => $eval['oldest_due_date'],
                'grace_ended_date' => $eval['grace_ended_date'],
                'block_scope' => $blockScope,
                'credit_hold' => $eval['credit_hold'],
                'overdue_invoices' => $eval['overdue_invoices'],
            ]
        );
    }

    public function consumeSingleBillOverride(CreditOverride $override, \App\Models\Invoice $invoice, ?int $actorId = null): void
    {
        $override->update([
            'status' => 'consumed',
            'invoice_id' => $invoice->id,
            'invoice_number' => $invoice->invoice_number,
        ]);

        \App\Models\AuditLog::create([
            'store_id' => $override->store_id,
            'user_id' => $actorId ?? $override->approver_id,
            'action' => 'credit_override_consumed',
            'entity_type' => 'credit_override',
            'entity_id' => $override->id,
            'new_values' => [
                'invoice_id' => $invoice->id,
                'invoice_number' => $invoice->invoice_number,
                'customer_id' => $override->customer_id,
                'approver_id' => $override->approver_id,
                'approver_name' => $override->approver_name,
                'counter_id' => $override->counter_id,
                'reason' => $override->reason,
            ],
        ]);
    }

    /**
     * Set-based store-wide recalculation designed for 100,000+ customers.
     *
     * @return array{ok:int,due_soon:int,overdue_in_grace:int,blocked:int,total:int,customer_statuses?:array<int,string>}
     */
    public function recalculateStoreStatuses(
        Store $store,
        ?Carbon $asOf = null,
        ?array $settingsOverride = null,
        bool $persist = true
    ): array {
        $tz = StoreClock::timezone($store);
        $today = ($asOf ? $asOf->copy()->setTimezone($tz) : StoreClock::today($store))->startOfDay();
        $todayStr = $today->toDateString();
        $settings = $settingsOverride ?? $this->effectiveSettings($store);

        $enabled = (bool) ($settings['credit_control_enabled'] ?? false);
        $defaultGrace = max(0, (int) ($settings['default_grace_days'] ?? 15));
        $minOverdue = round((float) ($settings['min_overdue_amount'] ?? 0), 2);
        $blockAfterGrace = (bool) ($settings['block_after_grace'] ?? true);
        $reminderWindow = $this->maxReminderWindow($settings);
        $dueSoonCutoff = $today->copy()->addDays($reminderWindow)->toDateString();

        $enforcementActive = true;
        if (!empty($settings['enforcement_start_date'])) {
            $enforcementActive = $todayStr >= substr((string) $settings['enforcement_start_date'], 0, 10);
        }

        // 1. Aggregate overdue & due-soon invoices per customer in one query
        $invoiceAggs = DB::table('invoices')
            ->where('store_id', $store->id)
            ->where('module_key', 'invoice')
            ->whereNotNull('customer_id')
            ->whereNotNull('due_date')
            ->where(fn ($q) => $q->where('status', '!=', 'cancelled')->orWhereNull('status'))
            ->whereRaw('(COALESCE(grand_total, 0) - COALESCE(paid_amount, 0)) > 0.005')
            ->groupBy('customer_id')
            ->selectRaw("
                customer_id,
                SUM(CASE WHEN due_date < ? THEN (COALESCE(grand_total, 0) - COALESCE(paid_amount, 0)) ELSE 0 END) as gross_overdue,
                MIN(CASE WHEN due_date < ? THEN due_date ELSE NULL END) as oldest_due_date,
                MAX(CASE WHEN due_date >= ? AND due_date <= ? THEN 1 ELSE 0 END) as has_due_soon
            ", [$todayStr, $todayStr, $todayStr, $dueSoonCutoff])
            ->get()
            ->keyBy('customer_id');

        // 2. Aggregate unallocated payments per customer in one query
        $paymentsAgg = DB::table('customer_payments')
            ->where('store_id', $store->id)
            ->groupBy('customer_id')
            ->selectRaw('customer_id, SUM(amount) as total_paid')
            ->pluck('total_paid', 'customer_id');

        $allocAgg = DB::table('payment_allocations as pa')
            ->join('customer_payments as cp', 'cp.id', '=', 'pa.payment_id')
            ->where('pa.store_id', $store->id)
            ->where('pa.payment_type', PaymentAllocation::TYPE_CUSTOMER_PAYMENT)
            ->groupBy('cp.customer_id')
            ->selectRaw('cp.customer_id, SUM(pa.amount) as total_allocated')
            ->pluck('total_allocated', 'cp.customer_id');

        // 3. Aggregate credit notes per customer in one query
        $creditNotesAgg = DB::table('invoices')
            ->where('store_id', $store->id)
            ->whereIn('module_key', self::RETURN_MODULE_KEYS)
            ->whereNotNull('customer_id')
            ->where(fn ($q) => $q->where('status', '!=', 'cancelled')->orWhereNull('status'))
            ->groupBy('customer_id')
            ->selectRaw('customer_id, SUM(CASE WHEN ABS(COALESCE(grand_total, 0)) > ABS(COALESCE(paid_amount, 0)) THEN ABS(COALESCE(grand_total, 0)) - ABS(COALESCE(paid_amount, 0)) ELSE 0 END) as total_cn')
            ->pluck('total_cn', 'customer_id');

        $walletAgg = $this->walletSpends($store->id)
            ->whereNotNull('wi.customer_id')
            ->groupBy('wi.customer_id')
            ->selectRaw('wi.customer_id, SUM(ip.amount) as total')
            ->pluck('total', 'customer_id');

        // 4. Active date overrides per customer in one query
        $activeOverrides = DB::table('credit_overrides')
            ->where('store_id', $store->id)
            ->where('override_type', 'until_date')
            ->where('status', 'active')
            ->whereDate('valid_until', '>=', $todayStr)
            ->pluck('customer_id')
            ->flip();

        $counts = ['ok' => 0, 'due_soon' => 0, 'overdue_in_grace' => 0, 'blocked' => 0, 'total' => 0];
        $toUpdate = ['ok' => [], 'due_soon' => [], 'overdue_in_grace' => [], 'blocked' => []];

        DB::table('parties')
            ->where('store_id', $store->id)
            ->where('type', 'customer')
            ->orderBy('id')
            ->select(['id', 'grace_days', 'never_block', 'credit_hold', 'credit_status'])
            ->chunkById(500, function ($rows) use (
                &$counts, &$toUpdate, $invoiceAggs, $paymentsAgg, $allocAgg, $creditNotesAgg, $walletAgg,
                $activeOverrides, $enabled, $defaultGrace, $minOverdue, $blockAfterGrace,
                $enforcementActive, $tz, $todayStr
            ) {
                foreach ($rows as $p) {
                    $counts['total']++;
                    $status = 'ok';

                    if ($p->credit_hold) {
                        $status = 'blocked';
                    } elseif ($enabled && isset($invoiceAggs[$p->id])) {
                        $agg = $invoiceAggs[$p->id];
                        $gross = round((float) $agg->gross_overdue, 2);
                        $unallocPay = max(0.0, (float) ($paymentsAgg[$p->id] ?? 0) - (float) ($allocAgg[$p->id] ?? 0));
                        $cn = max(0.0, (float) ($creditNotesAgg[$p->id] ?? 0) - (float) ($walletAgg[$p->id] ?? 0));
                        $netOverdue = round(max(0.0, $gross - $unallocPay - $cn), 2);

                        if ($netOverdue > $minOverdue + self::EPSILON && $agg->oldest_due_date) {
                            $graceDays = $p->grace_days !== null ? max(0, (int) $p->grace_days) : $defaultGrace;
                            $blockStart = Carbon::parse(substr((string) $agg->oldest_due_date, 0, 10), $tz)
                                ->addDays($graceDays + 1)
                                ->toDateString();

                            if ($todayStr >= $blockStart && $blockAfterGrace && $enforcementActive && !$p->never_block && !isset($activeOverrides[$p->id])) {
                                $status = 'blocked';
                            } else {
                                $status = 'overdue_in_grace';
                            }
                        } elseif ((int) $agg->has_due_soon === 1) {
                            $status = 'due_soon';
                        }
                    }

                    $counts[$status]++;
                    if ($p->credit_status !== $status) {
                        $toUpdate[$status][] = $p->id;
                    }
                }
            });

        if ($persist) {
            $now = now();
            foreach ($toUpdate as $status => $ids) {
                foreach (array_chunk($ids, 500) as $chunk) {
                    DB::table('parties')
                        ->where('store_id', $store->id)
                        ->whereIn('id', $chunk)
                        ->update([
                            'credit_status' => $status,
                            'credit_status_updated_at' => $now,
                        ]);
                }
            }
        }

        return $counts;
    }

    /**
     * 6-bucket customer receivables aging reconciled to invoices, receipts & credit notes.
     *
     * @return array<string, mixed>
     */
    public function agingBuckets(int $storeId, ?Carbon $asOf = null): array
    {
        $store = Store::findOrFail($storeId);
        $tz = StoreClock::timezone($store);
        $today = ($asOf ? $asOf->copy()->setTimezone($tz) : StoreClock::today($store))->startOfDay();
        $todayStr = $today->toDateString();

        $rows = DB::table('invoices as i')
            ->leftJoin('parties as c', 'c.id', '=', 'i.customer_id')
            ->where('i.store_id', $storeId)
            ->where('i.module_key', 'invoice')
            ->where(fn ($q) => $q->where('i.status', '!=', 'cancelled')->orWhereNull('i.status'))
            ->whereDate('i.invoice_date', '<=', $todayStr)
            ->whereRaw('(COALESCE(i.grand_total, 0) - COALESCE(i.paid_amount, 0)) > 0.005')
            ->get([
                'i.id', 'i.customer_id', 'i.customer_name', 'i.customer_phone',
                'i.invoice_date', 'i.due_date', 'i.grand_total', 'i.paid_amount',
                'c.name as party_name', 'c.phone as party_phone', 'c.credit_status',
            ]);

        $byCustomer = [];
        $totals = [
            'current' => 0.0,
            'days_1_15' => 0.0,
            'days_16_30' => 0.0,
            'days_31_60' => 0.0,
            'days_61_90' => 0.0,
            'days_91_plus' => 0.0,
            'total_outstanding' => 0.0,
        ];

        foreach ($rows as $r) {
            $unpaid = round(max(0.0, (float) $r->grand_total - (float) $r->paid_amount), 2);
            if ($unpaid <= self::EPSILON) {
                continue;
            }
            $custKey = $r->customer_id ? (string) $r->customer_id : ('name:' . ($r->customer_name ?: 'Walk-in'));
            if (!isset($byCustomer[$custKey])) {
                $byCustomer[$custKey] = [
                    'customer_id' => $r->customer_id ? (int) $r->customer_id : null,
                    'customer_name' => $r->party_name ?: ($r->customer_name ?: 'Walk-in Customer'),
                    'phone' => $r->party_phone ?: ($r->customer_phone ?: '-'),
                    'credit_status' => $r->credit_status ?? 'ok',
                    'current' => 0.0,
                    'days_1_15' => 0.0,
                    'days_16_30' => 0.0,
                    'days_31_60' => 0.0,
                    'days_61_90' => 0.0,
                    'days_91_plus' => 0.0,
                    'total_outstanding' => 0.0,
                    'invoice_count' => 0,
                ];
            }

            $dueStr = $r->due_date ? substr((string) $r->due_date, 0, 10) : substr((string) $r->invoice_date, 0, 10);
            $due = Carbon::parse($dueStr, $tz)->startOfDay();
            $daysPast = $due->lt($today) ? (int) $due->diffInDays($today) : 0;

            $bucket = match (true) {
                $daysPast === 0 => 'current',
                $daysPast <= 15 => 'days_1_15',
                $daysPast <= 30 => 'days_16_30',
                $daysPast <= 60 => 'days_31_60',
                $daysPast <= 90 => 'days_61_90',
                default => 'days_91_plus',
            };

            $byCustomer[$custKey][$bucket] = round($byCustomer[$custKey][$bucket] + $unpaid, 2);
            $byCustomer[$custKey]['total_outstanding'] = round($byCustomer[$custKey]['total_outstanding'] + $unpaid, 2);
            $byCustomer[$custKey]['invoice_count']++;

            $totals[$bucket] = round($totals[$bucket] + $unpaid, 2);
            $totals['total_outstanding'] = round($totals['total_outstanding'] + $unpaid, 2);
        }

        $customerRows = array_values($byCustomer);
        usort($customerRows, fn ($a, $b) => $b['total_outstanding'] <=> $a['total_outstanding']);

        return [
            'rows' => $customerRows,
            'totals' => $totals,
        ];
    }

    /** Store credit already spent through Wallet on live bills, per customer. */
    private function walletSpends(int $storeId, ?int $ignoreInvoiceId = null)
    {
        return DB::table('invoice_payments as ip')
            ->join('invoices as wi', 'wi.id', '=', 'ip.invoice_id')
            ->where('wi.store_id', $storeId)
            ->where('ip.payment_mode', 'Wallet')
            // A tender a revised bill superseded is not spent a second time.
            ->where(fn ($q) => $q->where('ip.status', '!=', 'refunded')->orWhereNull('ip.status'))
            ->where(fn ($q) => $q->where('wi.status', '!=', 'cancelled')->orWhereNull('wi.status'))
            ->when($ignoreInvoiceId, fn ($q) => $q->where('wi.id', '!=', $ignoreInvoiceId));
    }

    public function unallocatedCreditForCustomer(int $storeId, int $customerId, ?int $ignoreInvoiceId = null): float
    {
        $totalPaid = (float) DB::table('customer_payments')
            ->where('store_id', $storeId)
            ->where('customer_id', $customerId)
            ->sum('amount');

        $totalAllocated = (float) DB::table('payment_allocations as pa')
            ->join('customer_payments as cp', 'cp.id', '=', 'pa.payment_id')
            ->where('pa.store_id', $storeId)
            ->where('pa.payment_type', PaymentAllocation::TYPE_CUSTOMER_PAYMENT)
            ->where('cp.customer_id', $customerId)
            ->sum('pa.amount');

        $unallocatedPayments = max(0.0, round($totalPaid - $totalAllocated, 2));

        $creditNotes = (float) DB::table('invoices')
            ->where('store_id', $storeId)
            ->where('customer_id', $customerId)
            ->whereIn('module_key', self::RETURN_MODULE_KEYS)
            ->where(fn ($q) => $q->where('status', '!=', 'cancelled')->orWhereNull('status'))
            ->selectRaw('COALESCE(SUM(CASE WHEN ABS(COALESCE(grand_total, 0)) > ABS(COALESCE(paid_amount, 0)) THEN ABS(COALESCE(grand_total, 0)) - ABS(COALESCE(paid_amount, 0)) ELSE 0 END), 0) as total')
            ->value('total');

        $spent = (float) $this->walletSpends($storeId, $ignoreInvoiceId)
            ->where('wi.customer_id', $customerId)
            ->sum('ip.amount');

        return round(max(0.0, $unallocatedPayments + $creditNotes - $spent), 2);
    }

    public function activeDateOverride(int $storeId, int $customerId, string $todayStr): ?array
    {
        $override = CreditOverride::where('store_id', $storeId)
            ->where('customer_id', $customerId)
            ->where('override_type', 'until_date')
            ->where('status', 'active')
            ->whereDate('valid_until', '>=', $todayStr)
            ->orderByDesc('valid_until')
            ->first();

        if (!$override) {
            return null;
        }

        return [
            'id' => $override->id,
            'override_type' => $override->override_type,
            'valid_until' => $override->valid_until?->toDateString(),
            'approver_name' => $override->approver_name,
            'reason' => $override->reason,
        ];
    }

    private function maxReminderWindow(array $settings): int
    {
        $days = $settings['reminder_days_before'] ?? [3, 1];
        if (!is_array($days) || $days === []) {
            return 0;
        }

        return max(0, (int) max(array_map('intval', $days)));
    }
}
