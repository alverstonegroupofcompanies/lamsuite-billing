<?php

namespace Tests\Feature\Sync;

use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-106 / T4.4: POST /api/sync/push is the v2 door — one item, one key, one
 * verdict — and the v1 batch door keeps working beside it for the window.
 */
class SyncPushV2Test extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'V2 Push Store',
            'code' => 'V2PUSH-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    public function test_one_item_one_key_returns_one_verdict(): void
    {
        $res = $this->withHeader('X-Idempotency-Key', 'v2-1')->postJson('/api/sync/push', [
            'entity_type' => 'product',
            'action' => 'create',
            'entity_id' => 'ext-v2-1',
            'payload' => ['external_id' => 'ext-v2-1', 'name' => 'V2 Product', 'mrp' => 12, 'sel_rate' => 11],
        ]);

        $res->assertStatus(200)->assertJsonStructure([
            'success',
            'verdict' => ['status', 'entity_type', 'entity_id', 'server_version'],
        ]);
    }

    public function test_the_v1_batch_door_still_accepts_the_same_kind_of_item(): void
    {
        $res = $this->postJson('/api/sync/push/batch', [
            'items' => [[
                'id' => 'q-1',
                'entity_type' => 'product',
                'action' => 'create',
                'payload' => ['external_id' => 'ext-v1-1', 'name' => 'V1 Product', 'mrp' => 12, 'sel_rate' => 11],
            ]],
        ]);

        $res->assertStatus(200);
        $this->assertTrue((bool) $res->json('success'));
        $this->assertSame(1, $res->json('results.processed'));
    }

    public function test_a_disabled_store_refuses_the_push(): void
    {
        $this->store->update(['is_active' => false]);

        $res = $this->withHeader('X-Idempotency-Key', 'v2-disabled')->postJson('/api/sync/push', [
            'entity_type' => 'product',
            'action' => 'create',
            'payload' => ['external_id' => 'ext-off-1', 'name' => 'Off Store', 'mrp' => 1, 'sel_rate' => 1],
        ]);

        $res->assertStatus(403);
        $this->assertSame('STORE_DISABLED', $res->json('error'));
    }

    public function test_a_payload_missing_its_type_is_a_validation_error(): void
    {
        $res = $this->withHeader('X-Idempotency-Key', 'v2-bad')->postJson('/api/sync/push', [
            'action' => 'create',
            'payload' => [],
        ]);

        $res->assertStatus(422);
    }
}