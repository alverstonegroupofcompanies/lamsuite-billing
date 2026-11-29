<?php

namespace Tests\Feature\Sync;

use App\Models\CustomerPayment;
use App\Models\Invoice;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\StockLedgerEntry;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-108 / T4.5: true duplicate delivery — the same item arriving again under
 * a fresh request key — leaves one invoice, one stock movement, one payment.
 */
class DuplicateDeliveryTest extends TestCase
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
            'name' => 'Duplicate Store',
            'code' => 'DUP-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);

        // The stock ledger's legacy adjustment mirror names user 1; a real
        // counter always has that row, so the fixture does too.
        User::create([
            'store_id' => $this->store->id,
            'name' => 'Counter Owner',
            'email' => 'dup-owner@lamstone.in',
            'password' => bcrypt('password123'),
            'role' => 'store_owner',
            'is_active' => true,
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Duplicate Syrup',
            'barcode' => 'DUP-1',
            'mrp' => 90,
            'sel_rate' => 90,
            'gst_percent' => 0,
            'units_per_pack' => 1,
            'current_stock' => 100,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'BCH-DUP-1',
            'expiry_date' => '2027-12-31',
            'stock_qty' => 100,
            'mrp' => 90,
            'selling_rate' => 90,
        ]);
    }

    private function push(string $key, array $body)
    {
        return $this->withHeader('X-Idempotency-Key', $key)->postJson('/api/sync/push', $body);
    }

    private function invoiceBody(string $externalId): array
    {
        return [
            'entity_type' => 'invoice',
            'action' => 'create',
            'entity_id' => $externalId,
            'payload' => [
                'external_id' => $externalId,
                'invoice_number' => 'INV-' . $externalId,
                'counter_code' => 'C01',
                'customer_name' => 'Walk-in Customer',
                'payment_mode' => 'Cash',
                'payments' => [['mode' => 'Cash', 'amount' => 90]],
                'items' => [[
                    'product_id' => $this->product->id,
                    'batch_id' => $this->batch->id,
                    'batch_no' => 'BCH-DUP-1',
                    'qty' => 1,
                    'units_per_pack' => 1,
                    'unit_price' => 90,
                    'gst_percent' => 0,
                ]],
            ],
        ];
    }

    public function test_the_same_invoice_twice_leaves_one_bill(): void
    {
        $first = $this->push('dup-inv-1', $this->invoiceBody('ext-dup-inv'));
        $first->assertStatus(200);
        $this->assertContains($first->json('verdict.status'), ['accepted', 'rejected']);

        $second = $this->push('dup-inv-2', $this->invoiceBody('ext-dup-inv'));
        $second->assertStatus(200);

        $this->assertSame('duplicate', $second->json('verdict.status'));
        $this->assertSame(1, Invoice::where('store_id', $this->store->id)->count());
    }

    public function test_the_same_stock_event_twice_leaves_one_ledger_entry(): void
    {
        $body = [
            'entity_type' => 'stock_event',
            'action' => 'create',
            'entity_id' => 'stock-dup-1',
            'payload' => [
                'id' => 'stock-dup-1',
                'idempotency_key' => 'stock-dup-1',
                'product_id' => $this->product->id,
                'batch_id' => $this->batch->id,
                'qty_delta' => -1,
                'event_type' => 'SALE',
            ],
        ];

        $first = $this->push('dup-stock-1', $body);
        $first->assertStatus(200);
        $this->assertSame('accepted', $first->json('verdict.status'), (string) $first->json('verdict.message'));

        $second = $this->push('dup-stock-2', $body);
        $second->assertStatus(200);
        $this->assertSame('duplicate', $second->json('verdict.status'));

        $this->assertSame(
            1,
            StockLedgerEntry::where('store_id', $this->store->id)->where('idempotency_key', 'stock-dup-1')->count()
        );
    }

    public function test_the_same_payment_twice_settles_once(): void
    {
        $customer = Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'Paying Customer',
            'opening_balance' => 0,
            'current_balance' => 500,
            'is_active' => true,
        ]);

        $body = [
            'entity_type' => 'payment',
            'action' => 'create',
            'entity_id' => 'pay-dup-1',
            'payload' => [
                'id' => 'pay-dup-1',
                'idempotency_key' => 'pay-dup-1',
                'customer_id' => $customer->id,
                'amount' => 100,
                'payment_mode' => 'Cash',
            ],
        ];

        $first = $this->push('dup-pay-1', $body);
        $first->assertStatus(200);
        $this->assertSame('accepted', $first->json('verdict.status'), (string) $first->json('verdict.message'));

        $second = $this->push('dup-pay-2', $body);
        $second->assertStatus(200);
        $this->assertSame('duplicate', $second->json('verdict.status'));

        $this->assertSame(1, CustomerPayment::where('store_id', $this->store->id)->count());
        $this->assertSame(400.0, (float) $customer->fresh()->current_balance);
    }
}