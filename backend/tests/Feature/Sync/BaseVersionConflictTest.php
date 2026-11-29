<?php

namespace Tests\Feature\Sync;

use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-108 / T4.2: a master push names the version it started from. Fields
 * untouched on the server take the till's value, fields untouched locally keep
 * the server's, and a field both sides changed is a conflict — no clock wins.
 */
class BaseVersionConflictTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Product $product;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Merge Store',
            'code' => 'MERGE-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'external_id' => 'ext-merge-1',
            'name' => 'Server Name',
            'barcode' => 'MRG-1',
            'mrp' => 100,
            'sel_rate' => 90,
            'gst_percent' => 12,
        ]);
    }

    private function serverEditsPrice(): void
    {
        $this->product->refresh();
        $this->product->sel_rate = 95;
        $this->product->save();
        $this->product->refresh();
        $this->assertSame(2, (int) $this->product->version);
    }

    private function pushLocal(array $payload, int $baseVersion, string $key = 'merge-key-1')
    {
        return $this->withHeader('X-Idempotency-Key', $key)->postJson('/api/sync/push', [
            'entity_type' => 'product',
            'action' => 'update',
            'entity_id' => 'ext-merge-1',
            'base_version' => $baseVersion,
            'payload' => array_merge([
                'external_id' => 'ext-merge-1',
                'name' => 'Server Name',
                'barcode' => 'MRG-1',
                'mrp' => 100,
                'sel_rate' => 90,
                'gst_percent' => 12,
            ], $payload),
        ]);
    }

    public function test_a_field_only_the_till_touched_takes_the_till_value(): void
    {
        $this->serverEditsPrice();

        $res = $this->pushLocal([
            'name' => 'Till Name',
            'changed_fields' => ['name'],
        ], 1);

        $res->assertStatus(200);
        $this->assertSame('accepted', $res->json('verdict.status'));
        $this->assertSame(['name'], $res->json('verdict.merged_fields'));

        $this->product->refresh();
        $this->assertSame('Till Name', $this->product->name);
        $this->assertSame(95.0, (float) $this->product->sel_rate, 'The server edit must survive the merge.');
    }

    public function test_a_field_both_sides_changed_is_a_conflict_and_nothing_is_applied(): void
    {
        $this->serverEditsPrice();

        $res = $this->pushLocal([
            'sel_rate' => 80,
            'changed_fields' => ['sel_rate'],
        ], 1);

        $res->assertStatus(200);
        $this->assertSame('conflict', $res->json('verdict.status'));
        $this->assertSame(2, $res->json('verdict.server_version'));
        $this->assertSame(80, $res->json('verdict.diff.sel_rate.local'));
        $this->assertSame(95, $res->json('verdict.diff.sel_rate.server'));

        $this->product->refresh();
        $this->assertSame(95.0, (float) $this->product->sel_rate);
        $this->assertSame(2, (int) $this->product->version, 'A conflict must not write.');
    }

    public function test_a_field_both_sides_set_to_the_same_value_is_not_a_conflict(): void
    {
        $this->serverEditsPrice();

        $res = $this->pushLocal([
            'sel_rate' => 95,
            'changed_fields' => ['sel_rate'],
        ], 1);

        $res->assertStatus(200);
        $this->assertSame('accepted', $res->json('verdict.status'));
        $this->assertSame(3, $res->json('verdict.server_version'));
        $this->product->refresh();
        $this->assertSame(95.0, (float) $this->product->sel_rate);
    }

    public function test_a_current_base_version_is_applied_directly(): void
    {
        $res = $this->pushLocal([
            'name' => 'Renamed',
            'changed_fields' => ['name'],
        ], 1);

        $res->assertStatus(200);
        $this->assertSame('accepted', $res->json('verdict.status'));
        $this->product->refresh();
        $this->assertSame('Renamed', $this->product->name);
        $this->assertSame(2, (int) $this->product->version);
    }

    public function test_a_base_version_ahead_of_the_server_is_rejected(): void
    {
        $res = $this->pushLocal([
            'name' => 'From The Future',
            'changed_fields' => ['name'],
        ], 7);

        $res->assertStatus(200);
        $this->assertSame('rejected', $res->json('verdict.status'));
        $this->assertSame('base_version_ahead', $res->json('verdict.reason'));

        $this->product->refresh();
        $this->assertSame('Server Name', $this->product->name);
    }
}