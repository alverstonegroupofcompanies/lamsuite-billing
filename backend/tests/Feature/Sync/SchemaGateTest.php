<?php

namespace Tests\Feature\Sync;

use App\Models\CompanySetting;
use App\Models\Counter;
use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-008 / T7.6: a build the owner has declared too old may still read, but
 * it may not write. The push is refused whole with 426 before anything is
 * filed, and the heartbeat tells the till to go read-only for billing.
 */
class SchemaGateTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create(['name' => 'Gate Store', 'code' => 'GATE-01', 'is_active' => true]);
        $this->actAsClaimedCounterOfRequestedStore();
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    private function setMinVersion(string $version, ?int $storeId = null): void
    {
        CompanySetting::create([
            'store_id' => $storeId,
            'key' => 'min_required_desktop_version',
            'value' => ['version' => $version],
        ]);
    }

    private function push(string $appVersion): \Illuminate\Testing\TestResponse
    {
        return $this->withHeaders([
            'X-Idempotency-Key' => 'gate-' . $appVersion,
            'X-App-Version' => $appVersion,
        ])->postJson('/api/sync/push', [
            'entity_type' => 'product',
            'action' => 'create',
            'entity_id' => 'gate-ext-1',
            'payload' => ['external_id' => 'gate-ext-1', 'name' => 'Gate Product', 'mrp' => 10, 'sel_rate' => 9],
        ]);
    }

    public function test_a_build_below_the_minimum_is_refused_whole_with_426(): void
    {
        $this->setMinVersion('2.4.0');

        $this->push('2.3.9')
            ->assertStatus(426)
            ->assertJsonPath('error', 'APP_VERSION_UNSUPPORTED')
            ->assertJsonPath('min_version', '2.4.0');

        $this->assertSame(0, Product::where('store_id', $this->store->id)->count(), 'Nothing from the refused push may land.');
    }

    public function test_a_supported_build_pushes_normally(): void
    {
        $this->setMinVersion('2.4.0');

        $this->push('2.4.0')->assertOk()->assertJsonPath('success', true);

        $this->assertSame(1, Product::where('store_id', $this->store->id)->count());
    }

    public function test_the_minimum_is_read_per_store_before_the_global_one(): void
    {
        $this->setMinVersion('2.4.0');
        $this->setMinVersion('9.9.9', $this->store->id);

        $this->push('2.4.0')->assertStatus(426)->assertJsonPath('min_version', '9.9.9');
    }

    public function test_the_heartbeat_tells_an_old_till_to_bill_read_only(): void
    {
        $this->setMinVersion('2.4.0');
        Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Front',
            'status' => 'active',
            'device_uuid' => 'uuid-gate',
        ]);

        $old = $this->postJson('/api/device-sessions/heartbeat', [
            'device_uuid' => 'uuid-gate',
            'counter_code' => 'C01',
            'store_id' => $this->store->id,
            'status' => 'Active',
            'app_version' => '2.3.9',
        ])->assertOk();

        $this->assertTrue($old->json('app.read_only_billing'));
        $this->assertSame('outdated', $old->json('app.reason'));
        $this->assertSame('2.4.0', $old->json('app.min_version'));

        $current = $this->postJson('/api/device-sessions/heartbeat', [
            'device_uuid' => 'uuid-gate',
            'counter_code' => 'C01',
            'store_id' => $this->store->id,
            'status' => 'Active',
            'app_version' => '2.4.1',
        ])->assertOk();

        $this->assertFalse($current->json('app.read_only_billing'));
        $this->assertNull($current->json('app.reason'));
    }

    public function test_a_till_that_cannot_prove_its_version_bills_read_only(): void
    {
        Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C02',
            'counter_name' => 'Back',
            'status' => 'active',
            'device_uuid' => 'uuid-gate-2',
        ]);

        $res = $this->postJson('/api/device-sessions/heartbeat', [
            'device_uuid' => 'uuid-gate-2',
            'counter_code' => 'C02',
            'store_id' => $this->store->id,
            'status' => 'Active',
        ])->assertOk();

        $this->assertTrue($res->json('app.read_only_billing'));
        $this->assertSame('version_unknown', $res->json('app.reason'));
    }
}