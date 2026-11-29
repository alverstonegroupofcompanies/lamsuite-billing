<?php

namespace Tests\Feature\Sync;

use App\Models\Counter;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYN-005 / T8.4: the canary switch reaches the till on its own context, and an
 * owner turning v2 off for one store is the rollback signal the till obeys.
 */
class SyncProtocolFlagTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create(['name' => 'Canary Store', 'code' => 'CAN-01', 'is_active' => true]);
        Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Canary Counter',
            'status' => 'active',
            'device_uuid' => 'uuid-canary',
        ]);

        $this->actAsClaimedCounterOfRequestedStore();
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    public function test_v2_is_on_unless_the_owner_turns_it_off(): void
    {
        $this->getJson('/api/counter/context')
            ->assertOk()
            ->assertJsonPath('capabilities.sync_protocol_v2', true);
    }

    public function test_the_owners_off_switch_reaches_the_context(): void
    {
        $this->store->update(['feature_flags' => ['sync_protocol_v2' => false]]);

        $this->getJson('/api/counter/context')
            ->assertOk()
            ->assertJsonPath('capabilities.sync_protocol_v2', false);
    }
}