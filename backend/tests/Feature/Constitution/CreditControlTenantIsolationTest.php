<?php

namespace Tests\Feature\Constitution;

use App\Models\CreditControlSetting;
use App\Models\Party;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class CreditControlTenantIsolationTest extends TestCase
{
    use RefreshDatabase;

    public function test_store_a_credit_settings_and_customer_profile_are_isolated_from_store_b(): void
    {
        $storeA = Store::create(['name' => 'Store A', 'code' => 'STA', 'is_active' => true]);
        $storeB = Store::create(['name' => 'Store B', 'code' => 'STB', 'is_active' => true]);

        $adminA = User::create([
            'store_id' => $storeA->id,
            'name' => 'Owner A',
            'email' => 'ownera@test.local',
            'password' => bcrypt('secret'),
            'role' => 'store_owner',
        ]);

        CreditControlSetting::create(array_merge(CreditControlSetting::defaultAttributes(), [
            'store_id' => $storeA->id,
            'credit_control_enabled' => true,
            'default_credit_days' => 15,
        ]));

        CreditControlSetting::create(array_merge(CreditControlSetting::defaultAttributes(), [
            'store_id' => $storeB->id,
            'credit_control_enabled' => false,
            'default_credit_days' => 60,
        ]));

        $custB = Party::create([
            'store_id' => $storeB->id,
            'type' => 'customer',
            'name' => 'Store B Customer',
            'phone' => '9000000002',
            'is_active' => true,
        ]);

        Sanctum::actingAs($adminA);

        // Store A cannot read Store B's customer credit profile
        $this->withHeader('X-Store-Id', (string) $storeA->id)
            ->getJson("/api/admin/credit-control/customers/{$custB->id}")
            ->assertStatus(404);

        // Store A settings return Store A's 15 days, not Store B's 60 days
        $this->withHeader('X-Store-Id', (string) $storeA->id)
            ->getJson('/api/admin/credit-control/settings')
            ->assertOk()
            ->assertJsonPath('settings.default_credit_days', 15);
    }
}
