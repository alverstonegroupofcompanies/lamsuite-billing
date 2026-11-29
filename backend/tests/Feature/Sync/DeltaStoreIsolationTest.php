<?php

namespace Tests\Feature\Sync;

use App\Models\Party;
use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-109 / T7.7: checksums, a full resync and a tombstone are all store-scoped.
 * Nothing one store's feed says may move, count or delete another store's rows.
 */
class DeltaStoreIsolationTest extends TestCase
{
    use RefreshDatabase;

    private Store $a;
    private Store $b;

    protected function setUp(): void
    {
        parent::setUp();

        $this->a = Store::create(['name' => 'Store A', 'code' => 'ISO-A', 'is_active' => true]);
        $this->b = Store::create(['name' => 'Store B', 'code' => 'ISO-B', 'is_active' => true]);
    }

    private function product(Store $store, string $barcode): Product
    {
        return Product::create([
            'store_id' => $store->id,
            'name' => 'Product ' . $barcode,
            'barcode' => $barcode,
            'mrp' => 10,
            'sel_rate' => 9,
            'gst_percent' => 12,
        ]);
    }

    private function asStore(Store $store): void
    {
        $this->actAsClaimedCounterOfRequestedStore();
        $this->withHeader('X-Store-Id', (string) $store->id);
    }

    public function test_checksums_count_only_the_callers_store(): void
    {
        $this->product($this->a, 'A-1');
        $this->product($this->a, 'A-2');
        $this->product($this->b, 'B-1');

        $this->asStore($this->a);
        $a = $this->getJson('/api/sync/checksums?types[]=product')->assertOk();

        $this->asStore($this->b);
        $b = $this->getJson('/api/sync/checksums?types[]=product')->assertOk();

        $this->assertSame(2, $a->json('types.product.count'));
        $this->assertSame(1, $b->json('types.product.count'));
        $this->assertNotSame($a->json('types.product.hash'), $b->json('types.product.hash'));
    }

    public function test_a_full_resync_serves_only_the_calling_store(): void
    {
        $this->product($this->a, 'RA-1');
        $this->product($this->b, 'RB-1');
        Party::create(['store_id' => $this->b->id, 'type' => 'customer', 'name' => 'B Customer', 'is_active' => true]);

        $this->asStore($this->a);
        $res = $this->getJson('/api/sync/pull?types[]=product&types[]=party&epoch=1')->assertOk();

        $this->assertSame(['RA-1'], array_column(
            array_map(fn ($row) => $row['payload'], $res->json('changes.product.rows')),
            'barcode'
        ));
        $this->assertSame([], $res->json('changes.party.rows'), 'The other store\'s party must never cross the wire.');
    }

    public function test_a_tombstone_stays_in_its_own_stores_feed(): void
    {
        $gone = $this->product($this->a, 'DEL-1');
        $kept = $this->product($this->b, 'KEEP-1');
        $gone->delete();

        $this->asStore($this->b);
        $b = $this->getJson('/api/sync/pull?types[]=product&epoch=1')->assertOk();

        $ids = array_column($b->json('changes.product.rows'), 'id');
        $this->assertContains((string) $kept->id, $ids);
        $this->assertNotContains((string) $gone->id, $ids, 'Store A\'s tombstone is not Store B\'s to replay.');

        $this->asStore($this->a);
        $a = $this->getJson('/api/sync/pull?types[]=product&epoch=1')->assertOk();
        $ops = collect($a->json('changes.product.rows'))->keyBy('id');
        $this->assertSame('deleted', $ops[(string) $gone->id]['op'] ?? null);
    }
}