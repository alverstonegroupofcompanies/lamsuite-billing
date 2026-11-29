<?php

namespace Tests\Feature\Sync;

use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-108 / T5.6: the till's clock is not evidence. Whether it runs a day
 * ahead or a day behind, the same edits reach the same verdict, because the
 * version — not a timestamp — decides what happened first.
 */
class ClockNeverWinsTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Product $product;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Clock Store',
            'code' => 'CLK-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'external_id' => 'ext-clk-1',
            'name' => 'Clock Baseline',
            'barcode' => 'CLK-1',
            'mrp' => 100,
            'sel_rate' => 90,
            'gst_percent' => 12,
        ]);
    }

    private function serverEdit(): void
    {
        $this->product->refresh();
        $this->product->name = 'Server Name';
        $this->product->save();
    }

    private function pushWithClock(string $clock, string $key)
    {
        return $this->withHeader('X-Idempotency-Key', $key)->postJson('/api/sync/push', [
            'entity_type' => 'product',
            'action' => 'update',
            'entity_id' => 'ext-clk-1',
            'base_version' => 1,
            'payload' => [
                'external_id' => 'ext-clk-1',
                'name' => 'Till Name',
                'barcode' => 'CLK-1',
                'mrp' => 100,
                'sel_rate' => 90,
                'gst_percent' => 12,
                'client_timestamp' => $clock,
                'changed_fields' => ['name'],
            ],
        ]);
    }

    public function test_a_clock_ahead_of_the_server_does_not_win(): void
    {
        $this->serverEdit();
        $ahead = now()->addDay()->toIso8601String();

        $res = $this->pushWithClock($ahead, 'clk-key-ahead');

        $res->assertStatus(200);
        $this->assertSame('conflict', $res->json('verdict.status'));
        $res->assertJsonMissingPath('verdict.winner');
        $this->assertSame('Server Name', $this->product->fresh()->name);
    }

    public function test_a_clock_behind_the_server_does_not_lose(): void
    {
        $this->serverEdit();
        $behind = now()->subDay()->toIso8601String();

        $res = $this->pushWithClock($behind, 'clk-key-behind');

        $res->assertStatus(200);
        $this->assertSame('conflict', $res->json('verdict.status'));
        $this->assertSame('Server Name', $this->product->fresh()->name);
    }

    public function test_ahead_and_behind_produce_the_same_verdict(): void
    {
        $this->serverEdit();
        $ahead = $this->pushWithClock(now()->addDay()->toIso8601String(), 'clk-key-ahead-diff');
        $aheadVerdict = $ahead->json('verdict');

        $behind = $this->pushWithClock(now()->subDay()->toIso8601String(), 'clk-key-behind-diff');
        $behindVerdict = $behind->json('verdict');

        $strip = function (array $verdict): array {
            unset($verdict['entity_type'], $verdict['entity_id']);
            return $verdict;
        };
        $this->assertSame($strip($aheadVerdict), $strip($behindVerdict));
    }

    public function test_an_old_clock_does_not_block_a_field_only_the_till_touched(): void
    {
        $this->product->refresh();
        $this->product->sel_rate = 95; // server touched a different field
        $this->product->save();

        $res = $this->withHeader('X-Idempotency-Key', 'clk-key-merge')
            ->postJson('/api/sync/push', [
                'entity_type' => 'product',
                'action' => 'update',
                'entity_id' => 'ext-clk-1',
                'base_version' => 1,
                'payload' => [
                    'external_id' => 'ext-clk-1',
                    'name' => 'Till Rename',
                    'barcode' => 'CLK-1',
                    'mrp' => 100,
                    'sel_rate' => 90,
                    'gst_percent' => 12,
                    'client_timestamp' => '2001-01-01T00:00:00Z',
                    'changed_fields' => ['name'],
                ],
            ]);

        $res->assertStatus(200);
        $this->assertSame('accepted', $res->json('verdict.status'));
        $this->assertSame('Till Rename', $this->product->fresh()->name);
        $this->assertSame(95.0, (float) $this->product->fresh()->sel_rate);
    }
}