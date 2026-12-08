<?php

namespace Tests\Feature;

use App\Models\ActivationKey;
use App\Models\AuditLog;
use App\Models\Counter;
use App\Models\CounterToken;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class CounterTokenLifecycleTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private User $owner;

    protected function setUp(): void
    {
        parent::setUp();
        $this->store = Store::create([
            'name' => 'Lifecycle Store',
            'code' => 'LFC01',
            'state_code' => '32',
            'is_active' => true,
        ]);
        $this->owner = User::create([
            'name' => 'Store Owner',
            'email' => 'owner@lifecycle.test',
            'password' => bcrypt('Secret123!'),
            'role' => 'store_owner',
            'store_id' => $this->store->id,
            'is_active' => true,
        ]);
    }

    public function test_token_survives_100_uses_relogin_and_other_counter_claims(): void
    {
        $c1 = Counter::create(['store_id' => $this->store->id, 'counter_code' => 'C01', 'counter_name' => 'Counter 1']);
        $c2 = Counter::create(['store_id' => $this->store->id, 'counter_code' => 'C02', 'counter_name' => 'Counter 2']);

        $k1 = ActivationKey::generateForCounter($c1);
        $claim1 = $this->postJson('/api/counters/claim', [
            'code' => $k1['raw_key'],
            'device_uuid' => 'dev-c1',
            'device_name' => 'Till 1',
        ])->assertStatus(200);

        $token1 = $claim1->json('device_token');
        $headers1 = ['X-Device-Token' => $token1, 'X-Device-UUID' => 'dev-c1', 'X-Store-Id' => (string) $this->store->id];

        // Activation code is one-time use
        $this->postJson('/api/counters/claim', [
            'code' => $k1['raw_key'],
            'device_uuid' => 'dev-c1',
        ])->assertStatus(401);

        // Token works for 100 uses
        for ($i = 0; $i < 100; $i++) {
            $this->getJson('/api/dashboard/metrics', $headers1)->assertStatus(200);
        }

        // Another counter claiming does not invalidate Counter 1's token
        $k2 = ActivationKey::generateForCounter($c2);
        $this->postJson('/api/counters/claim', [
            'code' => $k2['raw_key'],
            'device_uuid' => 'dev-c2',
            'device_name' => 'Till 2',
        ])->assertStatus(200);

        $this->getJson('/api/dashboard/metrics', $headers1)->assertStatus(200);
        $this->postJson('/api/devices/validate', ['device_uuid' => 'dev-c1'], $headers1)
            ->assertStatus(200)
            ->assertJsonPath('valid', true);
    }

    public function test_expiry_extension_takes_effect_immediately_and_expired_or_revoked_return_distinct_codes(): void
    {
        Sanctum::actingAs($this->owner);

        // Owner sets default expiry for new counters
        $this->putJson('/api/admin/settings/counter-token-expiry', [
            'default_counter_token_expiry_days' => 30,
        ], ['X-Store-Id' => (string) $this->store->id])->assertStatus(200);

        $counter = Counter::create(['store_id' => $this->store->id, 'counter_code' => 'C03', 'counter_name' => 'Counter 3']);
        $issued = ActivationKey::generateForCounter($counter);
        $claim = $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'],
            'device_uuid' => 'dev-c3',
        ])->assertStatus(200);

        $token = $claim->json('device_token');
        $headers = ['X-Device-Token' => $token, 'X-Device-UUID' => 'dev-c3', 'X-Store-Id' => (string) $this->store->id];

        // Force token to be expired
        $tokenRow = CounterToken::where('counter_id', $counter->id)->firstOrFail();
        $tokenRow->update(['expires_at' => now()->subDay()]);

        $this->getJson('/api/counter/context', $headers)
            ->assertStatus(401)
            ->assertJsonPath('code', 'counter_token_expired');

        // Extend expiry from admin panel -> takes effect immediately with NO re-activation
        $this->putJson("/api/admin/counters/{$counter->id}/token-expiry", [
            'expires_at' => now()->addDays(15)->toDateString(),
        ], ['X-Store-Id' => (string) $this->store->id])->assertStatus(200);

        $this->getJson('/api/counter/context', $headers)->assertStatus(200);

        // Audit log recorded
        $this->assertTrue(
            AuditLog::where('action', 'counter_token_expiry_changed')
                ->where('entity_id', (string) $counter->id)
                ->exists()
        );

        // Wrong/missing token -> unauthenticated
        $this->getJson('/api/counter/context')
            ->assertStatus(401)
            ->assertJsonPath('code', 'unauthenticated');
        $this->getJson('/api/counter/context', ['X-Device-Token' => 'lsd_wrong_token'])
            ->assertStatus(401)
            ->assertJsonPath('code', 'unauthenticated');

        // Rotate token -> old token returns counter_token_revoked
        $this->postJson("/api/admin/counters/{$counter->id}/token-rotate", [], ['X-Store-Id' => (string) $this->store->id])
            ->assertStatus(200);

        $this->getJson('/api/counter/context', $headers)
            ->assertStatus(401)
            ->assertJsonPath('code', 'counter_token_revoked');

        // Re-issue with multi-use (is_single_use: false) and never_expires: true
        $reissued = $this->postJson("/api/admin/counters/{$counter->id}/reissue", [
            'is_single_use' => false,
            'never_expires' => true,
        ], ['X-Store-Id' => (string) $this->store->id])->assertStatus(200);

        $multiCode = $reissued->json('code');
        $this->assertNull($reissued->json('expires_at'));

        // Can be claimed multiple times on the same counter
        $this->postJson('/api/counters/claim', ['code' => $multiCode, 'device_uuid' => 'dev-c3'])->assertStatus(200);
        $this->postJson('/api/counters/claim', ['code' => $multiCode, 'device_uuid' => 'dev-c3'])->assertStatus(200);
    }
}
