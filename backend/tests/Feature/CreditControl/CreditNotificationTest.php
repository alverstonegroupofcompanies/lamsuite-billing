<?php

namespace Tests\Feature\CreditControl;

use App\Models\CreditControlSetting;
use App\Models\CreditNotificationLog;
use App\Models\Invoice;
use App\Models\Notification;
use App\Models\Party;
use App\Models\Store;
use App\Models\User;
use App\Services\Credit\CreditNotificationService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\TestCase;

class CreditNotificationTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private User $owner;
    private Party $customer;
    private CreditNotificationService $notifier;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Notify Store',
            'code' => 'NTF1',
            'timezone' => 'Asia/Kolkata',
            'is_active' => true,
        ]);

        $this->owner = User::create([
            'store_id' => $this->store->id,
            'name' => 'Store Owner',
            'email' => 'owner@ntf.test',
            'password' => bcrypt('secret'),
            'role' => 'store_owner',
        ]);

        CreditControlSetting::create(array_merge(CreditControlSetting::defaultAttributes(), [
            'store_id' => $this->store->id,
            'credit_control_enabled' => true,
            'default_credit_days' => 30,
            'default_grace_days' => 15,
            'reminder_days_before' => [3, 1],
            'notify_on_due_date' => true,
            'notify_on_grace_start' => true,
            'final_notice_days_before_block' => 2,
            'channels' => ['in_app' => true, 'email' => true, 'sms' => false, 'whatsapp' => false],
            'escalation_after_hours' => 24,
        ]));

        $this->customer = Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'Metro Clinic',
            'phone' => '9888777666',
            'email' => 'metro@clinic.test',
            'credit_limit' => 50000,
            'current_balance' => 1200,
            'is_active' => true,
        ]);

        $this->notifier = app(CreditNotificationService::class);
    }

    public function test_stage_notifications_are_deduplicated_per_customer_invoice_and_stage(): void
    {
        $inv = Invoice::create([
            'store_id' => $this->store->id,
            'module_key' => 'invoice',
            'invoice_number' => 'INV-NTF-1',
            'invoice_date' => '2026-12-01',
            'due_date' => '2026-12-31',
            'credit_days_applied' => 30,
            'customer_id' => $this->customer->id,
            'customer_name' => $this->customer->name,
            'grand_total' => 1200.00,
            'paid_amount' => 0.00,
            'payment_mode' => 'Credit',
            'payment_status' => 'unpaid',
            'status' => 'issued',
        ]);

        // 28 Dec (3 days before due): due_soon
        $d28 = Carbon::parse('2026-12-28 10:00:00', 'Asia/Kolkata');
        $r1 = $this->notifier->sweepStore($this->store, $d28);
        $this->assertGreaterThanOrEqual(1, $r1['notifications_created']);

        // Running again same day produces 0 duplicates
        $r2 = $this->notifier->sweepStore($this->store, $d28);
        $this->assertSame(0, $r2['notifications_created']);

        // 31 Dec: due_today
        $this->notifier->sweepStore($this->store, Carbon::parse('2026-12-31 10:00:00', 'Asia/Kolkata'));
        $this->assertTrue(Notification::where('store_id', $this->store->id)->where('type', 'credit_due_today')->exists());

        // 1 Jan: overdue_grace_started
        $this->notifier->sweepStore($this->store, Carbon::parse('2027-01-01 10:00:00', 'Asia/Kolkata'));
        $this->assertTrue(Notification::where('store_id', $this->store->id)->where('type', 'credit_overdue_grace_started')->exists());

        // 14 Jan (2 days before 16 Jan block): final_notice_before_block
        $this->notifier->sweepStore($this->store, Carbon::parse('2027-01-14 10:00:00', 'Asia/Kolkata'));
        $this->assertTrue(Notification::where('store_id', $this->store->id)->where('type', 'credit_final_notice_before_block')->exists());

        // 16 Jan: blocked
        $this->notifier->sweepStore($this->store, Carbon::parse('2027-01-16 10:00:00', 'Asia/Kolkata'));
        $this->assertTrue(Notification::where('store_id', $this->store->id)->where('type', 'credit_blocked')->exists());

        // Pay invoice -> unblocked_after_payment
        $inv->update(['paid_amount' => 1200.00, 'payment_status' => 'paid']);
        $this->notifier->sweepStore($this->store, Carbon::parse('2027-01-17 10:00:00', 'Asia/Kolkata'));
        $this->assertTrue(Notification::where('store_id', $this->store->id)->where('type', 'credit_unblocked_after_payment')->exists());
    }

    public function test_quiet_hours_defers_external_channels_and_escalation_fires_for_unacknowledged_blocks(): void
    {
        CreditControlSetting::where('store_id', $this->store->id)->update([
            'quiet_hours_start' => '21:00',
            'quiet_hours_end' => '08:00',
        ]);

        Invoice::create([
            'store_id' => $this->store->id,
            'module_key' => 'invoice',
            'invoice_number' => 'INV-NTF-QH',
            'invoice_date' => '2026-12-01',
            'due_date' => '2026-12-31',
            'credit_days_applied' => 30,
            'customer_id' => $this->customer->id,
            'customer_name' => $this->customer->name,
            'grand_total' => 500.00,
            'paid_amount' => 0.00,
            'payment_mode' => 'Credit',
            'payment_status' => 'unpaid',
            'status' => 'issued',
        ]);

        // Sweep during quiet hours (22:30 IST on 16 Jan)
        $this->notifier->sweepStore($this->store, Carbon::parse('2027-01-16 22:30:00', 'Asia/Kolkata'));

        $this->assertTrue(Notification::where('store_id', $this->store->id)->where('type', 'credit_blocked')->exists());
        $this->assertTrue(CreditNotificationLog::where('store_id', $this->store->id)
            ->where('channel', 'email')
            ->where('status', 'deferred_quiet_hours')
            ->exists());

        // Advance 25 hours -> escalation to store_owner
        $blockedNotif = Notification::where('store_id', $this->store->id)->where('type', 'credit_blocked')->firstOrFail();
        $blockedNotif->forceFill(['created_at' => now()->subHours(25)])->save();

        $this->notifier->sweepStore($this->store, Carbon::parse('2027-01-17 23:30:00', 'Asia/Kolkata'));

        $this->assertNotNull($blockedNotif->fresh()->escalated_at);
        $this->assertTrue(Notification::where('store_id', $this->store->id)->where('type', 'credit_blocked_escalated')->exists());
    }

    public function test_customer_reminders_require_consent_and_setting_enabled(): void
    {
        Invoice::create([
            'store_id' => $this->store->id,
            'module_key' => 'invoice',
            'invoice_number' => 'INV-CUST-1',
            'invoice_date' => '2026-12-01',
            'due_date' => '2026-12-31',
            'credit_days_applied' => 30,
            'customer_id' => $this->customer->id,
            'customer_name' => $this->customer->name,
            'grand_total' => 800.00,
            'paid_amount' => 0.00,
            'payment_mode' => 'Credit',
            'payment_status' => 'unpaid',
            'status' => 'issued',
        ]);

        // Off by default -> no customer log
        $this->notifier->sweepStore($this->store, Carbon::parse('2026-12-31 10:00:00', 'Asia/Kolkata'));
        $this->assertFalse(CreditNotificationLog::where('recipient_type', 'customer')->exists());

        // Enable customer reminders + consent
        CreditControlSetting::where('store_id', $this->store->id)->update(['customer_reminders_enabled' => true]);
        $this->customer->update([
            'reminder_consent' => true,
            'reminder_consent_channel' => 'whatsapp',
        ]);

        $this->notifier->sweepStore($this->store, Carbon::parse('2027-01-01 10:00:00', 'Asia/Kolkata'));
        $log = CreditNotificationLog::where('recipient_type', 'customer')->first();
        $this->assertNotNull($log);
        $this->assertSame('whatsapp', $log->channel);
        $this->assertSame('sent', $log->status);
    }
}
