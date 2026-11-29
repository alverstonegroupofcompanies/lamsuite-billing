<?php

namespace Tests\Feature\Sync;

use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-108 / T5.3: a master the till edited offline was deleted on the server.
 * The edit does not resurrect the row behind the owner's back: the push is
 * rejected as deleted_on_server and offers a restore, leaving the decision open.
 */
class DeletedOnServerTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Deleted Store',
            'code' => 'DEL-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    private function product(): Product
    {
        return Product::create([
            'store_id' => $this->store->id,
            'external_id' => 'ext-del-1',
            'name' => 'Doomed Syrup',
            'barcode' => 'DEL-1',
            'mrp' => 50,
            'sel_rate' => 45,
            'gst_percent' => 12,
        ]);
    }

    private function push(array $payload, ?int $baseVersion, string $key = 'del-key-1')
    {
        return $this->withHeader('X-Idempotency-Key', $key)->postJson('/api/sync/push', [
            'entity_type' => 'product',
            'action' => $baseVersion === null ? 'create' : 'update',
            'entity_id' => 'ext-del-1',
            'base_version' => $baseVersion,
            'payload' => array_merge([
                'external_id' => 'ext-del-1',
                'name' => 'Doomed Syrup',
                'barcode' => 'DEL-1',
                'mrp' => 50,
                'sel_rate' => 45,
                'gst_percent' => 12,
            ], $payload),
        ]);
    }

    public function test_an_edit_to_a_row_deleted_on_the_server_is_rejected_with_a_restore_offer(): void
    {
        $product = $this->product();
        $product->delete();
        $this->assertSame(0, Product::where('store_id', $this->store->id)->count());

        $res = $this->push(['name' => 'Edited While Away', 'changed_fields' => ['name']], 1);

        $res->assertStatus(200);
        $this->assertSame('rejected', $res->json('verdict.status'));
        $this->assertSame('deleted_on_server', $res->json('verdict.reason'));
        $this->assertTrue($res->json('verdict.restore_available'));

        $this->assertSame(
            0,
            Product::where('store_id', $this->store->id)->count(),
            'A stale edit must not silently bring the row back.'
        );
    }

    public function test_a_create_without_a_base_version_still_goes_through(): void
    {
        $res = $this->push(['name' => 'Brand New', 'changed_fields' => ['name']], null, 'del-key-new');

        $res->assertStatus(200);
        $this->assertSame('accepted', $res->json('verdict.status'), (string) $res->json('verdict.message'));
        $this->assertSame(1, Product::where('store_id', $this->store->id)->count());
    }

    public function test_an_edit_to_a_live_row_is_unaffected(): void
    {
        $this->product();

        $res = $this->push(['name' => 'Still Here', 'changed_fields' => ['name']], 1, 'del-key-live');

        $res->assertStatus(200);
        $this->assertSame('accepted', $res->json('verdict.status'));
        $this->assertSame('Still Here', Product::where('store_id', $this->store->id)->first()->name);
    }
}