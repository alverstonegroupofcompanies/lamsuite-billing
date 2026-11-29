<?php

namespace Tests\Feature\Sync;

use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-102 / T2.3: a write that lands after a page was read is not assumed
 * delivered; it appears on the next call from next_cursor.
 */
class CursorConcurrentWriteTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Concurrent Store',
            'code' => 'CONC-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    private function product(string $barcode): Product
    {
        return Product::create([
            'store_id' => $this->store->id,
            'name' => 'Concurrent ' . $barcode,
            'barcode' => $barcode,
            'mrp' => 10,
            'sel_rate' => 9,
            'gst_percent' => 12,
        ]);
    }

    public function test_a_change_written_during_a_pull_arrives_on_the_next_call(): void
    {
        foreach (['C-1', 'C-2', 'C-3'] as $barcode) {
            $this->product($barcode);
        }

        $first = $this->getJson('/api/sync/pull?types[]=product&epoch=1')->json('changes.product');
        $this->assertCount(3, $first['rows']);

        $late = $this->product('C-LATE');
        $newer = $this->product('C-NEWER');

        $second = $this->getJson('/api/sync/pull?types[]=product&epoch=1&cursors[product]=' . $first['next_cursor'])
            ->json('changes.product');

        $ids = array_column($second['rows'], 'id');
        $this->assertSame([(string) $late->id, (string) $newer->id], $ids);
        $this->assertGreaterThan($first['next_cursor'], $second['next_cursor']);
    }

    public function test_restarting_from_the_same_cursor_is_idempotent(): void
    {
        $this->product('R-1');
        $this->product('R-2');

        $a = $this->getJson('/api/sync/pull?types[]=product&epoch=1&cursors[product]=0')->json('changes.product');
        $b = $this->getJson('/api/sync/pull?types[]=product&epoch=1&cursors[product]=0')->json('changes.product');

        $this->assertSame($a, $b, 'The same cursor yields the same page; delivery is not destructive.');
    }
}