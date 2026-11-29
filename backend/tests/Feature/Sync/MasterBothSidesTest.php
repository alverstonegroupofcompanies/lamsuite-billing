<?php

namespace Tests\Feature\Sync;

use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-108 / T5.1: a master edited on both sides. The same field changed twice
 * is a conflict for that field; fields only one side touched merge without
 * asking anyone. Neither side's clock is consulted.
 */
class MasterBothSidesTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Product $product;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Both Sides Store',
            'code' => 'BOTH-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'external_id' => 'ext-both-1',
            'name' => 'Baseline Name',
            'barcode' => 'BOTH-1',
            'mrp' => 100,
            'sel_rate' => 90,
            'gst_percent' => 12,
        ]);
    }

    private function serverEdits(array $fields): void
    {
        $this->product->refresh();
        foreach ($fields as $field => $value) {
            $this->product->setAttribute($field, $value);
        }
        $this->product->save();
    }

    private function pushLocal(array $changes, int $baseVersion = 1)
    {
        return $this->withHeader('X-Idempotency-Key', 'both-sides-' . md5(json_encode($changes)))
            ->postJson('/api/sync/push', [
                'entity_type' => 'product',
                'action' => 'update',
                'entity_id' => 'ext-both-1',
                'base_version' => $baseVersion,
                'payload' => array_merge([
                    'external_id' => 'ext-both-1',
                    'name' => 'Baseline Name',
                    'barcode' => 'BOTH-1',
                    'mrp' => 100,
                    'sel_rate' => 90,
                    'gst_percent' => 12,
                ], $changes, [
                    'changed_fields' => array_keys(array_diff_key($changes, ['changed_fields' => true])),
                ]),
            ]);
    }

    public function test_the_same_field_edited_on_both_sides_conflicts_for_that_field(): void
    {
        $this->serverEdits(['name' => 'Server Name']);

        $res = $this->pushLocal(['name' => 'Till Name']);

        $res->assertStatus(200);
        $this->assertSame('conflict', $res->json('verdict.status'));
        $this->assertSame('Till Name', $res->json('verdict.diff.name.local'));
        $this->assertSame('Server Name', $res->json('verdict.diff.name.server'));

        $this->product->refresh();
        $this->assertSame('Server Name', $this->product->name, 'A conflict must not write.');
    }

    public function test_fields_only_one_side_touched_merge_without_a_conflict(): void
    {
        $this->serverEdits(['name' => 'Server Name']);

        $res = $this->pushLocal([
            'sel_rate' => 80,
            'mrp' => 110,
        ]);

        $res->assertStatus(200);
        $this->assertSame('accepted', $res->json('verdict.status'));
        $this->assertEqualsCanonicalizing(['sel_rate', 'mrp'], $res->json('verdict.merged_fields'));

        $this->product->refresh();
        $this->assertSame('Server Name', $this->product->name, 'The server field must survive.');
        $this->assertSame(80.0, (float) $this->product->sel_rate);
        $this->assertSame(110.0, (float) $this->product->mrp);
    }

    public function test_one_colliding_field_beside_mergeable_ones_still_blocks_the_whole_item(): void
    {
        $this->serverEdits(['name' => 'Server Name', 'gst_percent' => 18]);

        $res = $this->pushLocal([
            'name' => 'Till Name',      // both changed → conflict
            'sel_rate' => 80,           // only till → mergeable
        ]);

        $res->assertStatus(200);
        $this->assertSame('conflict', $res->json('verdict.status'));
        $this->assertArrayHasKey('name', $res->json('verdict.diff'));
        $this->assertArrayNotHasKey('sel_rate', $res->json('verdict.diff'));

        $this->product->refresh();
        $this->assertSame('Server Name', $this->product->name);
        $this->assertSame(90.0, (float) $this->product->sel_rate, 'Nothing is applied while one field conflicts.');
    }

    public function test_the_same_value_reached_independently_is_not_a_conflict(): void
    {
        $this->serverEdits(['name' => 'Agreed Name']);

        $res = $this->pushLocal(['name' => 'Agreed Name']);

        $res->assertStatus(200);
        $this->assertSame('accepted', $res->json('verdict.status'));
        $this->product->refresh();
        $this->assertSame('Agreed Name', $this->product->name);
    }
}