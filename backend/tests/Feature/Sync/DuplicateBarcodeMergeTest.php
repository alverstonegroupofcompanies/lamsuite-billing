<?php

namespace Tests\Feature\Sync;

use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-108 / T5.2: the same barcode typed on two counters. The second create
 * does not mint a twin product; the server answers duplicate and offers the
 * surviving row so the till can merge and re-point its queued documents.
 */
class DuplicateBarcodeMergeTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Product $survivor;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Barcode Store',
            'code' => 'BAR-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);

        $this->survivor = Product::create([
            'store_id' => $this->store->id,
            'external_id' => 'ext-bar-a',
            'name' => 'Crocin 500',
            'barcode' => '8901234567890',
            'mrp' => 30,
            'sel_rate' => 28,
            'gst_percent' => 12,
        ]);
    }

    private function pushCreate(string $key, array $payload)
    {
        return $this->withHeader('X-Idempotency-Key', $key)->postJson('/api/sync/push', [
            'entity_type' => 'product',
            'action' => 'create',
            'entity_id' => $payload['external_id'],
            'payload' => $payload,
        ]);
    }

    public function test_a_new_product_with_an_existing_barcode_is_a_duplicate_with_a_merge_offer(): void
    {
        $res = $this->pushCreate('bar-key-1', [
            'external_id' => 'ext-bar-b',
            'name' => 'Crocin 500mg Tablet',
            'barcode' => '8901234567890',
            'mrp' => 32,
            'sel_rate' => 30,
            'gst_percent' => 12,
        ]);

        $res->assertStatus(200);
        $this->assertSame('duplicate', $res->json('verdict.status'));
        $this->assertSame($this->survivor->id, $res->json('verdict.duplicate_of.id'));
        $this->assertSame('8901234567890', $res->json('verdict.duplicate_of.barcode'));
        $this->assertTrue($res->json('verdict.merge_offer'));

        $this->assertSame(1, Product::where('store_id', $this->store->id)->count());
    }

    public function test_a_different_barcode_creates_a_second_product(): void
    {
        $res = $this->pushCreate('bar-key-2', [
            'external_id' => 'ext-bar-c',
            'name' => 'Dolo 650',
            'barcode' => '8901234567891',
            'mrp' => 35,
            'sel_rate' => 33,
            'gst_percent' => 12,
        ]);

        $res->assertStatus(200);
        $this->assertSame('accepted', $res->json('verdict.status'), (string) $res->json('verdict.message'));
        $this->assertSame(2, Product::where('store_id', $this->store->id)->count());
    }

    public function test_the_same_product_pushed_twice_is_a_plain_duplicate(): void
    {
        Product::create([
            'store_id' => $this->store->id,
            'external_id' => 'ext-bar-d',
            'name' => 'Zincovit',
            'barcode' => '8901234567892',
            'mrp' => 120,
            'sel_rate' => 110,
            'gst_percent' => 12,
        ]);

        $payload = [
            'external_id' => 'ext-bar-d',
            'name' => 'Zincovit',
            'barcode' => '8901234567892',
            'mrp' => 120,
            'sel_rate' => 110,
            'gst_percent' => 12,
        ];

        $this->pushCreate('bar-key-3', $payload)->assertStatus(200);
        $res = $this->pushCreate('bar-key-4', $payload);

        $res->assertStatus(200);
        $this->assertSame('duplicate', $res->json('verdict.status'));
        $this->assertSame('ext-bar-d', $res->json('verdict.duplicate_of.external_id'));
    }
}