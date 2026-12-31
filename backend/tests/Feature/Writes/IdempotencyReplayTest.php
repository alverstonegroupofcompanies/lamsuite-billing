<?php

namespace Tests\Feature\Sync;

use App\Models\Product;
use App\Models\Store;
use App\Models\SyncIdempotencyKey;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-106 / T4.1: the same key replays the verdict it already gave. A
 * different body under the same key is a client bug and is refused, not filed.
 */
class IdempotencyReplayTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Idempotency Store',
            'code' => 'IDEM-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    private function push(string $key, array $overrides = [])
    {
        return $this->withHeader('X-Idempotency-Key', $key)->postJson('/api/sync/push', array_merge([
            'entity_type' => 'product',
            'action' => 'create',
            'entity_id' => 'ext-idem-1',
            'payload' => [
                'external_id' => 'ext-idem-1',
                'name' => 'Idempotent Syrup',
                'mrp' => 50,
                'sel_rate' => 45,
            ],
        ], $overrides));
    }

    public function test_the_same_key_twice_files_one_record_and_replays_the_same_body(): void
    {
        $first = $this->push('key-abc');
        $first->assertStatus(200);
        $this->assertSame('accepted', $first->json('verdict.status'));

        $second = $this->push('key-abc');
        $second->assertStatus(200);

        // MySQL reorders the keys of a stored JSON body.
        $this->assertEquals($first->json(), $second->json());
        $this->assertSame(1, Product::where('store_id', $this->store->id)->count());
        $this->assertSame(1, SyncIdempotencyKey::where('store_id', $this->store->id)->count());
    }

    public function test_a_different_body_under_the_same_key_is_refused_with_409(): void
    {
        $this->push('key-reused')->assertStatus(200);

        $res = $this->push('key-reused', [
            'payload' => [
                'external_id' => 'ext-idem-1',
                'name' => 'A Different Name',
                'mrp' => 50,
                'sel_rate' => 45,
            ],
        ]);

        $res->assertStatus(409);
        $this->assertSame('IDEMPOTENCY_KEY_REUSED', $res->json('error'));
        $this->assertSame('Idempotent Syrup', Product::where('store_id', $this->store->id)->first()->name);
    }

    public function test_the_same_key_in_another_store_is_a_separate_slot(): void
    {
        $this->push('shared-key')->assertStatus(200);

        $other = Store::create(['name' => 'Second Store', 'code' => 'IDEM-02', 'is_active' => true]);
        $this->withHeader('X-Store-Id', (string) $other->id);

        $res = $this->push('shared-key');
        $res->assertStatus(200);

        $this->assertSame(1, Product::where('store_id', $other->id)->count());
        $this->assertSame(2, SyncIdempotencyKey::count());
    }

    public function test_a_missing_key_is_a_400(): void
    {
        $this->autoIdempotencyKey = false;

        $res = $this->postJson('/api/sync/push', [
            'entity_type' => 'product',
            'action' => 'create',
            'payload' => ['external_id' => 'ext-x', 'name' => 'No Key'],
        ]);

        $res->assertStatus(400);
        $this->assertSame('IDEMPOTENCY_KEY_REQUIRED', $res->json('error'));
        $this->assertSame(0, Product::count());
    }

    public function test_key_order_inside_the_body_does_not_change_the_request(): void
    {
        $this->push('order-key', [
            'payload' => ['external_id' => 'ext-order', 'name' => 'Order Product', 'mrp' => 10, 'sel_rate' => 9],
        ])->assertStatus(200);

        $res = $this->push('order-key', [
            'payload' => ['sel_rate' => 9, 'mrp' => 10, 'name' => 'Order Product', 'external_id' => 'ext-order'],
        ]);

        $res->assertStatus(200);
        $this->assertSame('accepted', $res->json('verdict.status'));
    }
}