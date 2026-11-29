<?php

namespace Tests\Feature\Sync;

use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-102 / T2.2: row and byte caps never skip or repeat a change.
 */
class CursorPagingTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Paging Store',
            'code' => 'PAGE-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    private function product(string $barcode, string $name): Product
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

    public function test_a_thousand_changes_arrive_in_three_pages_with_none_lost_or_repeated(): void
    {
        for ($i = 1; $i <= 1001; $i++) {
            $this->product('BULK-' . $i, 'Bulk ' . $i);
        }

        $seen = [];
        $cursor = 0;
        $pages = 0;

        do {
            $res = $this->getJson("/api/sync/pull?types[]=product&epoch=1&limit=500&cursors[product]={$cursor}")
                ->assertStatus(200);

            $page = $res->json('changes.product');
            $pages++;

            foreach ($page['rows'] as $row) {
                $seen[] = $row['id'];
            }
            $this->assertLessThanOrEqual(500, count($page['rows']));
            $this->assertGreaterThanOrEqual($cursor, $page['next_cursor']);

            if (!$page['has_more']) {
                $this->assertGreaterThanOrEqual(1, count($page['rows']));
            }

            $cursor = $page['next_cursor'];
        } while ($page['has_more']);

        $this->assertSame(3, $pages);
        $this->assertCount(1001, $seen);
        $this->assertCount(1001, array_unique($seen));
    }

    public function test_the_byte_cap_ends_a_page_before_two_megabytes(): void
    {
        $big = str_repeat('x', 40000);
        for ($i = 1; $i <= 60; $i++) {
            $this->product('BIG-' . $i, $big . ' ' . $i);
        }

        $res = $this->getJson('/api/sync/pull?types[]=product&epoch=1&limit=500')
            ->assertStatus(200);

        $page = $res->json('changes.product');

        $this->assertTrue($page['has_more'], 'The page stopped at the byte cap, not the row cap.');
        $this->assertLessThan(60, count($page['rows']));
        $this->assertLessThanOrEqual(2 * 1024 * 1024 + 200 * 1024, strlen($res->getContent()));
    }
}