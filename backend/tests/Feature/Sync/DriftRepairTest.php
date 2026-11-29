<?php

namespace Tests\Feature\Sync;

use App\Models\Party;
use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYN-004 / T7.1 — the server half of drift repair. The checksum a till compares
 * against moves when (and only when) a row of that type changes, and re-pulling
 * the drifted type replays exactly the changed row.
 */
class DriftRepairTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create(['name' => 'Drift Store', 'code' => 'DRF-01', 'is_active' => true]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    private function product(string $barcode, array $overrides = []): Product
    {
        return Product::create(array_merge([
            'store_id' => $this->store->id,
            'name' => 'Drift Product ' . $barcode,
            'barcode' => $barcode,
            'mrp' => 10,
            'sel_rate' => 9,
            'gst_percent' => 12,
        ], $overrides));
    }

    private function checksums(array $types = []): array
    {
        $query = [];
        foreach ($types as $type) {
            $query[] = 'types[]=' . $type;
        }
        $suffix = $query === [] ? '' : '&' . implode('&', $query);

        return $this->getJson('/api/sync/checksums?days=30' . $suffix)->assertOk()->json('types');
    }

    public function test_only_the_changed_type_repairs(): void
    {
        $product = $this->product('DR-1');
        Party::create(['store_id' => $this->store->id, 'type' => 'customer', 'name' => 'Drift Party', 'is_active' => true]);

        $before = $this->checksums(['product', 'party']);
        $this->assertSame(1, $before['product']['count']);
        $this->assertSame(1, $before['party']['count']);

        // Corrupt one product the way a bad local row would look: its server
        // version moved on without the till seeing it.
        $product->update(['name' => 'Drift Product Renamed']);

        $after = $this->checksums(['product', 'party']);

        $this->assertNotSame($before['product']['hash'], $after['product']['hash'], 'The product checksum must move.');
        $this->assertSame($before['party']['hash'], $after['party']['hash'], 'An untouched type must not move.');

        // The repair pull for the drifted type alone replays the changed product
        // from the till's old cursor and says nothing about party.
        $pull = $this->getJson('/api/sync/pull?types[]=product&cursors[product]=1&epoch=1')->assertOk();
        $rows = collect($pull->json('changes.product.rows'));
        $this->assertTrue($rows->contains(fn ($row) => (string) $row['id'] === (string) $product->id));
        $this->assertArrayNotHasKey('party', $pull->json('changes'));
    }

    public function test_the_checksum_is_stable_between_identical_reads(): void
    {
        $this->product('DR-2');
        $this->product('DR-3');

        $first = $this->checksums(['product']);
        $second = $this->checksums(['product']);

        $this->assertSame($first['product'], $second['product']);
    }

    public function test_the_window_is_reported_and_another_store_is_not_counted(): void
    {
        $this->product('DR-4');
        $other = Store::create(['name' => 'Other Drift', 'code' => 'DRF-02', 'is_active' => true]);
        $otherProduct = Product::create([
            'store_id' => $other->id, 'name' => 'Other Product', 'barcode' => 'DR-OTHER',
            'mrp' => 5, 'sel_rate' => 4, 'gst_percent' => 12,
        ]);

        $res = $this->getJson('/api/sync/checksums?types[]=product')->assertOk();
        $this->assertSame(30, $res->json('window_days'));
        $this->assertSame(1, $res->json('types.product.count'), "Another store's product must not leak into this checksum.");
        $this->assertNotNull($otherProduct);
    }
}