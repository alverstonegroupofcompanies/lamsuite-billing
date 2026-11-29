<?php

namespace Tests\Feature\Sync;

use App\Models\Party;
use App\Models\Product;
use App\Models\Store;
use App\Models\StoreSyncState;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-102 / T2.4: a cursor the feed cannot serve is named, with an exact
 * reason, and only that type is held back.
 */
class ResyncRequiredTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Resync Store',
            'code' => 'RSC-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    private function product(string $barcode, string $name = 'Resync Product'): Product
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

    public function test_an_unknown_type_asks_for_a_resync_and_leaves_known_types_alone(): void
    {
        $this->product('U-1');

        $res = $this->getJson('/api/sync/pull?types[]=product&types[]=ghost&epoch=1')
            ->assertStatus(200);

        $this->assertSame([['type' => 'ghost', 'reason' => 'unknown_type']], $res->json('resync_required'));
        $this->assertCount(1, $res->json('changes.product.rows'));
        $this->assertArrayNotHasKey('ghost', $res->json('changes'));
    }

    public function test_an_epoch_mismatch_holds_back_every_requested_type(): void
    {
        $this->product('E-1');
        StoreSyncState::where('store_id', $this->store->id)->update(['epoch' => 2]);

        $res = $this->getJson('/api/sync/pull?types[]=product&types[]=party&epoch=1')
            ->assertStatus(200);

        $this->assertSame([
            ['type' => 'product', 'reason' => 'epoch_mismatch'],
            ['type' => 'party', 'reason' => 'epoch_mismatch'],
        ], $res->json('resync_required'));
        $this->assertSame([], $res->json('changes'));

        $current = $this->getJson('/api/sync/pull?types[]=product&epoch=2')->assertStatus(200);
        $this->assertSame([], $current->json('resync_required'));
        $this->assertCount(1, $current->json('changes.product.rows'));
    }

    public function test_a_cursor_below_the_compaction_floor_resyncs_only_that_type(): void
    {
        for ($i = 1; $i <= 5; $i++) {
            $this->product('C-' . $i);
        }
        Party::create(['store_id' => $this->store->id, 'type' => 'customer', 'name' => 'Late Party', 'is_active' => true]);

        StoreSyncState::where('store_id', $this->store->id)->update(['compacted_through_seq' => 5]);

        $res = $this->getJson('/api/sync/pull?types[]=product&types[]=party&epoch=1&cursors[product]=3&cursors[party]=5')
            ->assertStatus(200);

        $this->assertSame([['type' => 'product', 'reason' => 'cursor_below_compaction']], $res->json('resync_required'));
        $this->assertArrayNotHasKey('product', $res->json('changes'));
        $this->assertCount(1, $res->json('changes.party.rows'), 'A type at or above the floor still pulls.');
    }

    public function test_a_schema_the_server_does_not_know_asks_every_type_to_resync(): void
    {
        $this->product('S-1');

        $res = $this->getJson('/api/sync/pull?types[]=product&epoch=1&schema_version=99')
            ->assertStatus(200);

        $this->assertSame([['type' => 'product', 'reason' => 'schema_change']], $res->json('resync_required'));
        $this->assertSame([], $res->json('changes'));
    }

    public function test_a_cursor_ahead_of_the_server_is_not_served_as_empty(): void
    {
        $this->product('A-1');

        $res = $this->getJson('/api/sync/pull?types[]=product&epoch=1&cursors[product]=9999')
            ->assertStatus(200);

        $this->assertSame([['type' => 'product', 'reason' => 'epoch_mismatch']], $res->json('resync_required'));
        $this->assertSame([], $res->json('changes'));
    }
}