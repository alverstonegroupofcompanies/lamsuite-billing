<?php

namespace Tests\Feature\Sync;

use App\Models\Party;
use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * SYNC-110 / T2.6: a checksum is a cheap second opinion — count plus a hash of
 * the (id,version) pairs — so a till can prove its cache matches without a page.
 */
class ChecksumTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Checksum Store',
            'code' => 'SUM-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    private function product(string $barcode, string $name = 'Product'): Product
    {
        return Product::create([
            'store_id' => $this->store->id,
            'name' => $name,
            'barcode' => $barcode,
            'mrp' => 10,
            'sel_rate' => 9,
            'gst_percent' => 12,
        ]);
    }

    public function test_checksums_report_counts_and_a_deterministic_hash(): void
    {
        $this->product('S-1');
        $this->product('S-2');
        Party::create(['store_id' => $this->store->id, 'type' => 'customer', 'name' => 'C', 'is_active' => true]);

        $a = $this->getJson('/api/sync/checksums?types[]=product&types[]=party')->assertStatus(200);
        $b = $this->getJson('/api/sync/checksums?types[]=product&types[]=party')->assertStatus(200);

        $this->assertSame(2, $a->json('types.product.count'));
        $this->assertSame(1, $a->json('types.party.count'));
        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $a->json('types.product.hash'));
        $this->assertSame($a->json('types'), $b->json('types'), 'The same rows hash the same way.');
        $this->assertSame($a->json('epoch'), $b->json('epoch'));
    }

    public function test_a_version_change_changes_the_hash_not_the_count(): void
    {
        $product = $this->product('S-1');
        $before = $this->getJson('/api/sync/checksums?types[]=product')->json('types.product');

        $product->update(['mrp' => 11]);
        $after = $this->getJson('/api/sync/checksums?types[]=product')->json('types.product');

        $this->assertSame($before['count'], $after['count']);
        $this->assertNotSame($before['hash'], $after['hash']);
    }

    public function test_the_window_keeps_old_rows_out(): void
    {
        $fresh = $this->product('W-1');
        $old = $this->product('W-2');
        DB::table('products')->where('id', $old->id)->update(['updated_at' => now()->subDays(60)]);

        $narrow = $this->getJson('/api/sync/checksums?types[]=product&days=30')->json('types.product');
        $wide = $this->getJson('/api/sync/checksums?types[]=product&days=90')->json('types.product');

        $this->assertSame(1, $narrow['count']);
        $this->assertSame(2, $wide['count']);
        $this->assertNotSame($narrow['hash'], $wide['hash']);
    }

    public function test_checksums_stay_inside_the_store(): void
    {
        $other = Store::create(['name' => 'Other', 'code' => 'SUM-02', 'is_active' => true]);
        Product::create(['store_id' => $other->id, 'name' => 'Foreign', 'barcode' => 'F-1', 'mrp' => 1, 'sel_rate' => 1, 'gst_percent' => 12]);
        $this->product('S-1');

        $res = $this->getJson('/api/sync/checksums?types[]=product')->assertStatus(200);

        $this->assertSame(1, $res->json('types.product.count'));
    }
}