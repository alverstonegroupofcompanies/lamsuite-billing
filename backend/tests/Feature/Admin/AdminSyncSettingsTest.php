<?php

namespace Tests\Feature;

use App\Models\CompanySetting;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * SYN-003 / T6.8 — the owner decides how long the change feed is kept and what
 * a counter may do offline. The bounds are enforced at save time and the values
 * ride the settings document the till already polls.
 */
class AdminSyncSettingsTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private User $owner;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Sync Policy Store', 'code' => 'SPL-01', 'store_type' => 'pharmacy',
            'state_code' => '32', 'is_active' => true, 'version' => 1,
        ]);
        $this->owner = User::create([
            'name' => 'Owner', 'email' => 'owner@sync-policy.in', 'password' => bcrypt('secret-pass'),
            'role' => 'store_owner', 'store_id' => $this->store->id,
        ]);
    }

    private function save(array $body)
    {
        Sanctum::actingAs($this->owner);

        return $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->postJson('/api/admin/settings', $body);
    }

    private function tillSettings()
    {
        $this->actAsClaimedCounterOfRequestedStore();

        return $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->getJson('/api/settings')
            ->assertOk();
    }

    public function test_the_owner_sets_retention_and_offline_permissions_and_the_till_reads_them(): void
    {
        $this->save([
            'sync' => [
                'retention_days' => 14,
                'offline_permissions' => [
                    'cashier' => ['invoice_create', 'returns'],
                    'pharmacist' => ['invoice_create'],
                ],
            ],
        ])->assertOk();

        $stored = CompanySetting::where('store_id', $this->store->id)->where('key', 'sync')->first();
        $this->assertNotNull($stored);
        $this->assertSame(14, $stored->value['retention_days']);

        $till = $this->tillSettings()
            ->assertJsonPath('sync.retention_days', 14)
            ->assertJsonPath('sync.offline_permissions.cashier', ['invoice_create', 'returns'])
            ->assertJsonPath('offline_permissions.pharmacist', ['invoice_create']);

        // The save bumps the store version, which is the "settings changed"
        // signal the till's pull compares against.
        $this->assertGreaterThan(1, $till->json('settings_version'));
    }

    public function test_retention_outside_seven_to_ninety_days_is_refused(): void
    {
        $this->save(['sync' => ['retention_days' => 3]])
            ->assertStatus(422)
            ->assertJsonPath('error', 'SYNC_RETENTION_OUT_OF_BOUNDS');

        $this->save(['sync' => ['retention_days' => 120]])
            ->assertStatus(422)
            ->assertJsonPath('error', 'SYNC_RETENTION_OUT_OF_BOUNDS');

        $this->assertNull(
            CompanySetting::where('store_id', $this->store->id)->where('key', 'sync')->first(),
            'A refused retention must not be stored.'
        );
        $this->tillSettings()->assertJsonPath('sync.retention_days', 30);
    }

    public function test_offline_permissions_must_be_a_list_per_role(): void
    {
        $this->save(['offline_permissions' => ['cashier' => 'invoice_create']])
            ->assertStatus(422)
            ->assertJsonPath('error', 'OFFLINE_PERMISSIONS_INVALID');

        $this->save(['offline_permissions' => 'everyone'])
            ->assertStatus(422)
            ->assertJsonPath('error', 'OFFLINE_PERMISSIONS_INVALID');
    }

    public function test_the_offline_billing_switch_rides_the_feed(): void
    {
        $this->store->update(['feature_flags' => ['allow_offline_billing' => false]]);

        $this->tillSettings()
            ->assertJsonPath('feature_flags.allow_offline_billing', false)
            ->assertJsonPath('sync.allow_offline_billing', false);
    }
}