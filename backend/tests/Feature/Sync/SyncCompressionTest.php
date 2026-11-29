<?php

namespace Tests\Feature\Sync;

use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-102 / T2.7: compression is the edge's job. The application returns plain
 * JSON and leaves Content-Encoding to the proxy, so a test or a LAN peer that
 * cannot decompress still reads the body.
 */
class SyncCompressionTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Compression Store',
            'code' => 'ZIP-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    public function test_the_app_does_not_compress_and_leaves_that_to_the_edge(): void
    {
        Product::create([
            'store_id' => $this->store->id,
            'name' => 'Zip Product',
            'barcode' => 'Z-1',
            'mrp' => 1,
            'sel_rate' => 1,
            'gst_percent' => 12,
        ]);

        $res = $this->withHeader('Accept-Encoding', 'gzip, br')
            ->getJson('/api/sync/pull?types[]=product&epoch=1')
            ->assertStatus(200);

        $this->assertNull($res->headers->get('Content-Encoding'));
        $this->assertStringStartsWith('{', (string) $res->getContent());
        $this->assertSame(1, count($res->json('changes.product.rows')));
    }
}