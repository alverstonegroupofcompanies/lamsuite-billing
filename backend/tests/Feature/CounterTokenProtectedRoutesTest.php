<?php

namespace Tests\Feature;

use App\Models\Counter;
use App\Models\Device;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class CounterTokenProtectedRoutesTest extends TestCase
{
    use RefreshDatabase;

    public function test_valid_counter_token_accesses_protected_routes_and_missing_token_returns_401(): void
    {
        $store = Store::create([
            'name' => 'Route Test Store',
            'code' => 'RTS01',
            'state_code' => '32',
            'is_active' => true,
        ]);
        $rawToken = 'lsd_valid_counter_token_for_routes_test_123456';
        $counter = Counter::create([
            'store_id' => $store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Front Counter',
            'status' => Counter::STATUS_ACTIVE,
            'device_uuid' => 'dev-route-test-1',
            'device_token_hash' => hash('sha256', $rawToken),
            'unlock_pin_hash' => Hash::make('4829'),
        ]);

        Device::create([
            'store_id' => $store->id,
            'counter_id' => $counter->id,
            'device_uuid' => 'dev-route-test-1',
            'device_name' => 'Front Counter',
            'device_token_hash' => hash('sha256', $rawToken),
            'status' => 'active',
        ]);

        // Unauthenticated requests return 401 DEVICE_AUTH_FAILED
        $this->getJson('/api/dashboard/metrics')
            ->assertStatus(401)
            ->assertJsonPath('error', 'DEVICE_AUTH_FAILED');

        $headers = [
            'X-Device-Token' => $rawToken,
            'X-Device-UUID' => 'dev-route-test-1',
            'X-Store-Id' => (string) $store->id,
        ];

        $this->getJson('/api/dashboard/metrics', $headers)->assertStatus(200);
        $this->getJson('/api/counter/context', $headers)->assertStatus(200);
        $this->postJson('/api/counter/unlock', ['pin' => '4829'], $headers)
            ->assertStatus(200)
            ->assertJsonPath('success', true);
    }
}
