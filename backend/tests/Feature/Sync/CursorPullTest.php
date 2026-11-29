<?php

namespace Tests\Feature\Sync;

use App\Models\Party;
use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-102 / T2.1: the v2 pull is cursor-based. A type is absent unless the
 * caller asked for it, and next_cursor is the last seq the caller received.
 */
class CursorPullTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Pull Store',
            'code' => 'PULL-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    private function product(string $name, string $barcode): Product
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

    public function test_pull_returns_only_the_requested_types_with_a_row_per_change(): void
    {
        $this->product('Dolo 650', 'P-1');
        $this->product('Crocin', 'P-2');
        Party::create(['store_id' => $this->store->id, 'type' => 'customer', 'name' => 'Alpha', 'is_active' => true]);

        $res = $this->getJson('/api/sync/pull?types[]=product&cursors[product]=0&epoch=1')
            ->assertStatus(200)
            ->assertJsonStructure([
                'epoch',
                'changes' => ['product' => ['rows', 'next_cursor', 'has_more']],
                'resync_required',
                'server_time',
            ]);

        $this->assertSame(['product'], array_keys($res->json('changes')));
        $this->assertSame(2, count($res->json('changes.product.rows')));
        $this->assertSame(2, $res->json('changes.product.next_cursor'));
        $this->assertFalse($res->json('changes.product.has_more'));
        $this->assertSame([], $res->json('resync_required'));

        $row = $res->json('changes.product.rows.0');
        $this->assertSame(['id', 'op', 'version', 'changed_fields', 'payload'], array_keys($row));
        $this->assertSame('created', $row['op']);
        $this->assertSame(1, $row['version']);
        $this->assertSame('Dolo 650', $row['payload']['name']);
        $this->assertStringContainsString('T', (string) $res->json('server_time'));
    }

    public function test_next_cursor_only_returns_what_came_after_it(): void
    {
        foreach (['P-1', 'P-2', 'P-3'] as $i => $barcode) {
            $this->product('Product ' . $i, $barcode);
        }

        $first = $this->getJson('/api/sync/pull?types[]=product&epoch=1')->json('changes.product');
        $this->assertCount(3, $first['rows']);

        $again = $this->getJson('/api/sync/pull?types[]=product&epoch=1&cursors[product]=' . $first['next_cursor'])->json('changes.product');
        $this->assertSame([], $again['rows']);
        $this->assertSame($first['next_cursor'], $again['next_cursor']);
        $this->assertFalse($again['has_more']);
    }

    public function test_the_pull_carries_no_settings_or_unrequested_master_types(): void
    {
        $this->product('Only Product', 'P-ONLY');

        $res = $this->getJson('/api/sync/pull')->assertStatus(200);

        $this->assertArrayNotHasKey('settings', $res->json());
        $this->assertArrayHasKey('product', $res->json('changes'));
        $this->assertArrayHasKey('party', $res->json('changes'), 'Every registry type is requested by default.');
    }
}