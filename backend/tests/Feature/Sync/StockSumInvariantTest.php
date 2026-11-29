<?php

namespace Tests\Feature\Sync;

use App\Models\Invoice;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\StockLedgerEntry;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-108 / T5.4: stock is a ledger, not a field. Two counters selling the
 * same pack offline must both land: the movements add up, and an append-only
 * document that arrives twice is a duplicate, never a conflict.
 */
class StockSumInvariantTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Product $product;
    private ProductBatch $batch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Ledger Store',
            'code' => 'LED-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);

        User::create([
            'store_id' => $this->store->id,
            'name' => 'Counter Owner',
            'email' => 'led-owner@lamstone.in',
            'password' => bcrypt('password123'),
            'role' => 'store_owner',
            'is_active' => true,
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Ledger Tablet',
            'barcode' => 'LED-1',
            'mrp' => 10,
            'sel_rate' => 10,
            'gst_percent' => 0,
            'units_per_pack' => 1,
            'current_stock' => 100,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'LED-B1',
            'expiry_date' => '2027-12-31',
            'stock_qty' => 100,
            'mrp' => 10,
            'selling_rate' => 10,
        ]);
    }

    private function pushStock(string $key, string $eventKey, string $counter): void
    {
        $res = $this->withHeader('X-Idempotency-Key', $key)->postJson('/api/sync/push', [
            'entity_type' => 'stock_event',
            'action' => 'create',
            'entity_id' => $eventKey,
            'payload' => [
                'id' => $eventKey,
                'idempotency_key' => $eventKey,
                'counter_code' => $counter,
                'product_id' => $this->product->id,
                'batch_id' => $this->batch->id,
                'qty_delta' => -1,
                'event_type' => 'SALE',
            ],
        ]);

        $res->assertStatus(200);
        $this->assertSame('accepted', $res->json('verdict.status'), (string) $res->json('verdict.message'));
    }

    public function test_movements_from_two_counters_both_land_and_sum(): void
    {
        $this->pushStock('led-key-1', 'led-stock-c01', 'C01');
        $this->pushStock('led-key-2', 'led-stock-c02', 'C02');

        $rows = StockLedgerEntry::where('store_id', $this->store->id)->get();
        $this->assertCount(2, $rows);
        $this->assertSame(-2.0, (float) $rows->sum('qty_delta'));

        $this->assertSame(98.0, (float) $this->batch->fresh()->stock_qty);
    }

    public function test_an_append_only_invoice_arriving_twice_is_a_duplicate_not_a_conflict(): void
    {
        $body = [
            'entity_type' => 'invoice',
            'action' => 'create',
            'entity_id' => 'ext-append-1',
            'payload' => [
                'external_id' => 'ext-append-1',
                'invoice_number' => 'C01-INV-9001',
                'counter_code' => 'C01',
                'customer_name' => 'Walk-in Customer',
                'payment_mode' => 'Cash',
                'payments' => [['mode' => 'Cash', 'amount' => 10]],
                'items' => [[
                    'product_id' => $this->product->id,
                    'batch_id' => $this->batch->id,
                    'batch_no' => 'LED-B1',
                    'qty' => 1,
                    'units_per_pack' => 1,
                    'unit_price' => 10,
                    'gst_percent' => 0,
                ]],
            ],
        ];

        $first = $this->withHeader('X-Idempotency-Key', 'led-inv-1')->postJson('/api/sync/push', $body);
        $first->assertStatus(200);
        $this->assertSame('accepted', $first->json('verdict.status'), (string) $first->json('verdict.message'));

        // Even claiming an old base version and stale clock, a second delivery
        // is still the same bill.
        $body['base_version'] = 1;
        $body['payload']['client_timestamp'] = now()->subDay()->toIso8601String();
        $second = $this->withHeader('X-Idempotency-Key', 'led-inv-2')->postJson('/api/sync/push', $body);

        $second->assertStatus(200);
        $this->assertSame('duplicate', $second->json('verdict.status'));
        $this->assertSame(1, Invoice::where('store_id', $this->store->id)->count());
        $this->assertSame(-1.0, (float) StockLedgerEntry::where('store_id', $this->store->id)->sum('qty_delta'));
    }
}