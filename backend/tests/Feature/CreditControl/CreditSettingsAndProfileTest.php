<?php

namespace Tests\Feature\CreditControl;

use App\Models\AuditLog;
use App\Models\CreditControlSetting;
use App\Models\CreditControlSettingVersion;
use App\Models\Invoice;
use App\Models\Party;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class CreditSettingsAndProfileTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private User $owner;
    private User $admin;
    private Party $customer;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'HQ Store',
            'code' => 'HQ1',
            'timezone' => 'Asia/Kolkata',
            'is_active' => true,
        ]);

        $this->owner = User::create([
            'store_id' => $this->store->id,
            'name' => 'Owner',
            'email' => 'owner@hq.test',
            'password' => bcrypt('secret'),
            'role' => 'store_owner',
        ]);

        $this->admin = User::create([
            'store_id' => $this->store->id,
            'name' => 'Branch Admin',
            'email' => 'admin@hq.test',
            'password' => bcrypt('secret'),
            'role' => 'admin',
            'permissions' => [
                'settings' => ['view', 'edit'],
                'masters' => ['view', 'edit'],
                'reports' => ['view', 'export'],
            ],
        ]);

        $this->customer = Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'Clinic A',
            'phone' => '9876500001',
            'credit_limit' => 25000,
            'current_balance' => 1500,
            'is_active' => true,
        ]);

        Invoice::create([
            'store_id' => $this->store->id,
            'module_key' => 'invoice',
            'invoice_number' => 'INV-SET-1',
            'invoice_date' => now('Asia/Kolkata')->subDays(50)->toDateString(),
            'due_date' => now('Asia/Kolkata')->subDays(20)->toDateString(),
            'credit_days_applied' => 30,
            'customer_id' => $this->customer->id,
            'customer_name' => $this->customer->name,
            'grand_total' => 1500.00,
            'paid_amount' => 0.00,
            'payment_mode' => 'Credit',
            'payment_status' => 'unpaid',
            'status' => 'issued',
        ]);
    }

    public function test_org_defaults_owner_lock_and_versioned_audit(): void
    {
        Sanctum::actingAs($this->owner);

        $orgRes = $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->putJson('/api/admin/credit-control/org-settings', [
                'settings' => [
                    'credit_control_enabled' => true,
                    'default_credit_days' => 30,
                    'default_grace_days' => 15,
                    'block_after_grace' => true,
                ],
                'locked_fields' => ['default_credit_days', 'default_grace_days'],
                'reason' => 'Standardize 30+15 policy',
            ]);

        $orgRes->assertOk()->assertJsonPath('org_setting.version', 1);

        // Non-owner admin cannot modify a locked field
        Sanctum::actingAs($this->admin);
        $lockedRes = $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->putJson('/api/admin/credit-control/settings', [
                'default_credit_days' => 60,
                'reason' => 'Trying to weaken rule',
            ]);
        $lockedRes->assertStatus(403);

        // Non-owner admin CAN modify unlocked field
        $unlockedRes = $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->putJson('/api/admin/credit-control/settings', [
                'min_overdue_amount' => 250.00,
                'reason' => 'Ignore tiny balances',
            ]);
        $unlockedRes->assertOk();

        $this->assertGreaterThanOrEqual(1, CreditControlSettingVersion::count());
        $this->assertTrue(AuditLog::where('action', 'credit_settings_updated')->exists());
    }

    public function test_impact_preview_and_master_switch_off_lifts_blocks(): void
    {
        Sanctum::actingAs($this->owner);

        $preview = $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->postJson('/api/admin/credit-control/settings/preview', [
                'credit_control_enabled' => true,
                'default_credit_days' => 30,
                'default_grace_days' => 10,
                'block_after_grace' => true,
            ]);

        $preview->assertOk()
            ->assertJsonPath('counts.blocked', 1);

        // Save enabled=true then turn OFF -> blocks lift immediately
        $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->putJson('/api/admin/credit-control/settings', [
                'credit_control_enabled' => true,
                'default_grace_days' => 10,
                'reason' => 'Enable',
            ])->assertOk();

        $this->assertSame('blocked', $this->customer->fresh()->credit_status);

        $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->putJson('/api/admin/credit-control/settings', [
                'credit_control_enabled' => false,
                'reason' => 'Disable master switch',
            ])->assertOk();

        $this->assertSame('ok', $this->customer->fresh()->credit_status);
    }

    public function test_customer_credit_profile_hold_release_and_consent(): void
    {
        Sanctum::actingAs($this->admin);

        // Hold requires reason
        $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->postJson("/api/admin/credit-control/customers/{$this->customer->id}/hold", [])
            ->assertStatus(422);

        $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->postJson("/api/admin/credit-control/customers/{$this->customer->id}/hold", [
                'reason' => 'Bounced cheque',
            ])->assertOk();

        $this->assertTrue((bool) $this->customer->fresh()->credit_hold);
        $this->assertSame('blocked', $this->customer->fresh()->credit_status);

        $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->postJson("/api/admin/credit-control/customers/{$this->customer->id}/unhold", [
                'reason' => 'Cheque cleared',
            ])->assertOk();

        $this->assertFalse((bool) $this->customer->fresh()->credit_hold);

        $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->putJson("/api/admin/credit-control/customers/{$this->customer->id}/credit-profile", [
                'credit_days' => 45,
                'grace_days' => 5,
                'never_block' => true,
                'reminder_consent' => true,
                'reminder_consent_channel' => 'whatsapp',
            ])->assertOk();

        $fresh = $this->customer->fresh();
        $this->assertSame(45, $fresh->credit_days);
        $this->assertTrue((bool) $fresh->never_block);
        $this->assertTrue((bool) $fresh->reminder_consent);
        $this->assertSame('whatsapp', $fresh->reminder_consent_channel);
    }
}
