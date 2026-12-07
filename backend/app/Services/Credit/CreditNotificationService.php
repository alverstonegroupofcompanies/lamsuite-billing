<?php

namespace App\Services\Credit;

use App\Models\CreditControlSetting;
use App\Models\CreditNotificationLog;
use App\Models\Invoice;
use App\Models\Notification;
use App\Models\Party;
use App\Models\Store;
use App\Services\StoreClock;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Evaluates credit notification stages per store, deduplicates per
 * (store, customer, invoice, stage), respects quiet hours, handles
 * digest mode, escalates unacknowledged blocks, and dispatches consented
 * customer reminders.
 */
class CreditNotificationService
{
    public function __construct(private readonly CreditControlService $credit)
    {
    }

    /**
     * @return array{statuses:array<string,int>,notifications_created:int,escalations:int,customer_reminders:int}
     */
    public function sweepStore(Store $store, ?Carbon $now = null): array
    {
        $tz = StoreClock::timezone($store);
        $nowTz = ($now ? $now->copy()->setTimezone($tz) : StoreClock::now($store));
        $today = $nowTz->copy()->startOfDay();
        $todayStr = $today->toDateString();

        $settings = $this->credit->effectiveSettings($store);
        $enabled = (bool) ($settings['credit_control_enabled'] ?? false);

        // Remember who was previously blocked before recalculating
        $previouslyBlockedIds = Party::where('store_id', $store->id)
            ->where('type', 'customer')
            ->where('credit_status', 'blocked')
            ->pluck('id')
            ->flip();

        $statuses = $this->credit->recalculateStoreStatuses($store, $today, $settings, true);

        if (!$enabled) {
            return [
                'statuses' => $statuses,
                'notifications_created' => 0,
                'escalations' => 0,
                'customer_reminders' => 0,
            ];
        }

        $created = 0;
        $customerReminders = 0;
        $digestMode = (bool) ($settings['digest_mode'] ?? false);
        $digestItems = [];

        $reminderDaysBefore = array_map('intval', is_array($settings['reminder_days_before'] ?? null) ? $settings['reminder_days_before'] : [3, 1]);
        $notifyOnDueDate = (bool) ($settings['notify_on_due_date'] ?? true);
        $notifyOnGraceStart = (bool) ($settings['notify_on_grace_start'] ?? true);
        $finalNoticeDays = max(0, (int) ($settings['final_notice_days_before_block'] ?? 2));
        $defaultGrace = max(0, (int) ($settings['default_grace_days'] ?? 15));
        $minOverdue = round((float) ($settings['min_overdue_amount'] ?? 0), 2);
        $inQuietHours = $this->isInQuietHours($nowTz, $settings);

        // Fetch all open invoices for this store with due_date
        $openInvoices = Invoice::where('store_id', $store->id)
            ->where('module_key', 'invoice')
            ->whereNotNull('customer_id')
            ->whereNotNull('due_date')
            ->where(fn ($q) => $q->where('status', '!=', 'cancelled')->orWhereNull('status'))
            ->whereRaw('(COALESCE(grand_total, 0) - COALESCE(paid_amount, 0)) > 0.005')
            ->with('customer')
            ->get();

        foreach ($openInvoices as $inv) {
            $customer = $inv->customer;
            if (!$customer) {
                continue;
            }
            $dueStr = $inv->due_date->toDateString();
            $due = Carbon::parse($dueStr, $tz)->startOfDay();
            $unpaid = round((float) $inv->grand_total - (float) $inv->paid_amount, 2);
            $graceDays = $customer->grace_days !== null ? max(0, (int) $customer->grace_days) : $defaultGrace;
            $blockDate = $due->copy()->addDays($graceDays + 1);
            $blockDateStr = $blockDate->toDateString();

            $stage = null;
            $daysOverdue = 0;

            if ($today->lt($due)) {
                $daysLeft = (int) $today->diffInDays($due);
                if (in_array($daysLeft, $reminderDaysBefore, true)) {
                    $stage = 'due_soon';
                }
            } elseif ($today->equalTo($due)) {
                if ($notifyOnDueDate) {
                    $stage = 'due_today';
                }
            } else {
                $daysOverdue = (int) $due->diffInDays($today);
                if ($todayStr >= $blockDateStr) {
                    if ($unpaid > $minOverdue + CreditControlService::EPSILON && !$customer->never_block) {
                        $stage = 'blocked';
                    }
                } elseif ($daysOverdue === 1 && $notifyOnGraceStart) {
                    $stage = 'overdue_grace_started';
                } elseif ($finalNoticeDays > 0 && (int) $today->diffInDays($blockDate) === $finalNoticeDays) {
                    $stage = 'final_notice_before_block';
                }
            }

            if ($stage === null) {
                continue;
            }

            $dedupKey = "{$customer->id}:{$inv->id}:{$stage}";
            if ($stage === 'due_soon') {
                $daysLeft = (int) $today->diffInDays($due);
                $dedupKey .= ":{$daysLeft}";
            }

            $payload = [
                'customer_id' => $customer->id,
                'customer_name' => $customer->name,
                'invoice_id' => $inv->id,
                'invoice_number' => $inv->invoice_number,
                'overdue_amount' => $unpaid,
                'days_overdue' => $daysOverdue,
                'due_date' => $dueStr,
                'block_starts_on' => $blockDateStr,
                'stage' => $stage,
            ];

            if (!$this->claimDedup($store->id, $customer->id, $inv->id, $stage, 'in_app', 'staff', null, $dedupKey, $payload, $inQuietHours, $nowTz)) {
                continue;
            }

            if ($digestMode && $stage !== 'blocked') {
                $digestItems[] = $payload;
            } else {
                Notification::create([
                    'store_id' => $store->id,
                    'title' => $this->stageTitle($stage, $customer->name),
                    'message' => $this->stageMessage($stage, $customer->name, $inv->invoice_number, $unpaid, $daysOverdue, $blockDateStr),
                    'type' => "credit_{$stage}",
                    'data' => $payload,
                ]);
                $created++;
            }

            $this->logExternalChannels($store, $customer, $inv->id, $stage, $dedupKey, $payload, $settings, $inQuietHours, $nowTz);
            if ($this->dispatchCustomerReminder($store, $customer, $inv, $stage, $dedupKey, $payload, $settings, $inQuietHours, $nowTz)) {
                $customerReminders++;
            }
        }

        if ($digestMode && $digestItems !== []) {
            Notification::create([
                'store_id' => $store->id,
                'title' => 'Daily Credit Control Digest (' . count($digestItems) . ' alerts)',
                'message' => count($digestItems) . ' credit reminder(s) generated for ' . $todayStr . '.',
                'type' => 'credit_daily_digest',
                'data' => ['date' => $todayStr, 'items' => $digestItems],
            ]);
            $created++;
        }

        // Unblocked after payment notifications
        if ($previouslyBlockedIds->isNotEmpty()) {
            $nowUnblocked = Party::where('store_id', $store->id)
                ->whereIn('id', $previouslyBlockedIds->keys()->all())
                ->where('credit_status', '!=', 'blocked')
                ->get();

            foreach ($nowUnblocked as $cust) {
                $dedupKey = "{$cust->id}:unblocked:{$todayStr}";
                $payload = [
                    'customer_id' => $cust->id,
                    'customer_name' => $cust->name,
                    'stage' => 'unblocked_after_payment',
                ];
                if ($this->claimDedup($store->id, $cust->id, null, 'unblocked_after_payment', 'in_app', 'staff', null, $dedupKey, $payload, $inQuietHours, $nowTz)) {
                    Notification::create([
                        'store_id' => $store->id,
                        'title' => "Credit Unblocked: {$cust->name}",
                        'message' => "{$cust->name} is now unblocked after payment.",
                        'type' => 'credit_unblocked_after_payment',
                        'data' => $payload,
                    ]);
                    $created++;
                }
            }
        }

        // Escalate unacknowledged blocked-customer alerts to owner
        $escalations = $this->escalateUnacknowledgedBlocks($store, $settings, $nowTz);

        return [
            'statuses' => $statuses,
            'notifications_created' => $created,
            'escalations' => $escalations,
            'customer_reminders' => $customerReminders,
        ];
    }

    private function escalateUnacknowledgedBlocks(Store $store, array $settings, Carbon $nowTz): int
    {
        $hours = max(1, (int) ($settings['escalation_after_hours'] ?? 24));
        $cutoff = now()->subHours($hours);

        $pending = Notification::where('store_id', $store->id)
            ->where('type', 'credit_blocked')
            ->whereNull('acknowledged_at')
            ->whereNull('escalated_at')
            ->where('created_at', '<=', $cutoff)
            ->get();

        $count = 0;
        foreach ($pending as $notif) {
            $notif->update(['escalated_at' => now()]);
            Notification::create([
                'store_id' => $store->id,
                'title' => 'Escalation: Unacknowledged Credit Block',
                'message' => 'Unacknowledged alert: ' . $notif->message,
                'type' => 'credit_blocked_escalated',
                'recipient_role' => 'store_owner',
                'data' => array_merge($notif->data ?? [], ['parent_notification_id' => $notif->id]),
            ]);
            $count++;
        }

        return $count;
    }

    private function claimDedup(
        int $storeId,
        int $customerId,
        ?int $invoiceId,
        string $stage,
        string $channel,
        string $recipientType,
        ?string $recipientRef,
        string $dedupKey,
        array $payload,
        bool $inQuietHours,
        Carbon $nowTz
    ): bool {
        $fullKey = "{$channel}:{$recipientType}:{$dedupKey}";
        $exists = CreditNotificationLog::where('store_id', $storeId)
            ->where('dedup_key', $fullKey)
            ->exists();

        if ($exists) {
            return false;
        }

        CreditNotificationLog::create([
            'store_id' => $storeId,
            'customer_id' => $customerId,
            'invoice_id' => $invoiceId,
            'stage' => $stage,
            'channel' => $channel,
            'recipient_type' => $recipientType,
            'recipient_ref' => $recipientRef,
            'status' => ($channel !== 'in_app' && $inQuietHours) ? 'deferred_quiet_hours' : 'sent',
            'sent_at' => ($channel !== 'in_app' && $inQuietHours) ? null : $nowTz->copy()->utc(),
            'deferred_until' => ($channel !== 'in_app' && $inQuietHours) ? $nowTz->copy()->addHours(8)->utc() : null,
            'dedup_key' => $fullKey,
            'payload' => $payload,
        ]);

        return true;
    }

    private function logExternalChannels(
        Store $store,
        Party $customer,
        int $invoiceId,
        string $stage,
        string $dedupKey,
        array $payload,
        array $settings,
        bool $inQuietHours,
        Carbon $nowTz
    ): void {
        $channels = $settings['channels'] ?? [];
        foreach (['email', 'sms', 'whatsapp'] as $ch) {
            if (!empty($channels[$ch])) {
                $this->claimDedup($store->id, $customer->id, $invoiceId, $stage, $ch, 'staff', 'store_recipients', $dedupKey, $payload, $inQuietHours, $nowTz);
            }
        }
    }

    private function dispatchCustomerReminder(
        Store $store,
        Party $customer,
        Invoice $inv,
        string $stage,
        string $dedupKey,
        array $payload,
        array $settings,
        bool $inQuietHours,
        Carbon $nowTz
    ): bool {
        if (!($settings['customer_reminders_enabled'] ?? false)) {
            return false;
        }
        if (!$customer->reminder_consent) {
            return false;
        }
        $channel = $customer->reminder_consent_channel ?: 'sms';
        $templates = $settings['customer_templates'] ?? CreditControlSetting::DEFAULT_TEMPLATES;
        $tpl = $templates[$stage] ?? CreditControlSetting::DEFAULT_TEMPLATES[$stage] ?? 'Payment reminder for {invoice_number}.';

        $rendered = strtr($tpl, [
            '{customer_name}' => $customer->name,
            '{invoice_number}' => $inv->invoice_number,
            '{overdue_amount}' => number_format((float) $payload['overdue_amount'], 2),
            '{due_date}' => (string) $payload['due_date'],
            '{block_date}' => (string) $payload['block_starts_on'],
        ]);

        $payload['rendered_message'] = $rendered;

        return $this->claimDedup(
            $store->id,
            $customer->id,
            $inv->id,
            $stage,
            $channel,
            'customer',
            $customer->phone ?: $customer->email,
            $dedupKey,
            $payload,
            $inQuietHours,
            $nowTz
        );
    }

    private function isInQuietHours(Carbon $nowTz, array $settings): bool
    {
        $start = $settings['quiet_hours_start'] ?? null;
        $end = $settings['quiet_hours_end'] ?? null;
        if (!$start || !$end) {
            return false;
        }

        $current = $nowTz->format('H:i');
        if ($start <= $end) {
            return $current >= $start && $current <= $end;
        }

        // Overnight window e.g. 21:00 to 08:00
        return $current >= $start || $current <= $end;
    }

    private function stageTitle(string $stage, string $customerName): string
    {
        return match ($stage) {
            'due_soon' => "Credit Due Soon: {$customerName}",
            'due_today' => "Credit Due Today: {$customerName}",
            'overdue_grace_started' => "Credit Overdue (Grace Started): {$customerName}",
            'final_notice_before_block' => "Final Notice Before Credit Block: {$customerName}",
            'blocked' => "Credit Blocked: {$customerName}",
            default => "Credit Notice: {$customerName}",
        };
    }

    private function stageMessage(string $stage, string $customerName, string $invoiceNumber, float $amount, int $daysOverdue, string $blockDate): string
    {
        $amt = number_format($amount, 2);

        return match ($stage) {
            'due_soon' => "{$customerName}: Invoice {$invoiceNumber} for ₹{$amt} is due soon.",
            'due_today' => "{$customerName}: Invoice {$invoiceNumber} for ₹{$amt} is due today.",
            'overdue_grace_started' => "{$customerName}: Invoice {$invoiceNumber} (₹{$amt}) is {$daysOverdue} day(s) overdue. Block starts {$blockDate}.",
            'final_notice_before_block' => "{$customerName}: Final notice for {$invoiceNumber} (₹{$amt}). Credit block starts {$blockDate}.",
            'blocked' => "{$customerName}: Credit blocked for {$invoiceNumber} (₹{$amt}, {$daysOverdue} days overdue). Block started {$blockDate}.",
            default => "{$customerName}: {$invoiceNumber} (₹{$amt}).",
        };
    }
}
