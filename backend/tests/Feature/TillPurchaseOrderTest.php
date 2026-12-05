<?php

namespace Tests\Feature;

use App\Models\Counter;
use App\Models\Party;
use App\Models\Product;
use App\Models\Purchase;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * ONL-001: a purchase order raised at the till is filed by the server, which draws
 * its PO number from the store's own series. The till sends no number of its own.
 */
class TillPurchaseOrderTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Store $other;
    private Counter $counter;
    private Party $supplier;
    private Product $product;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Order Store',
            'code' => 'ORS1',
            'gst_type' => 'regular',
            'tax_mode' => 'exclusive',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->other = Store::create([
            'name' => 'Other Order Store',
            'code' => 'ORS2',
            'gst_type' => 'regular',
            'tax_mode' => 'exclusive',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->counter = Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Counter 01',
            'status' => 'active',
            'device_uuid' => 'uuid_po_c01',
            'unlock_pin_hash' => Hash::make('1234'),
        ]);

        $this->supplier = Party::create([
            'store_id' => $this->store->id,
            'name' => 'Kerala Wholesale Depot',
            'type' => 'supplier',
            'phone' => '9800000001',
            'is_active' => true,
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Coconut Oil 500ml',
            'external_id' => 'prod_ext_5',
            'hsn_code' => '1513',
            'current_stock' => 0,
            'mrp' => 120.00,
            'sel_rate' => 110.00,
            'gst_percent' => 5.00,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);
    }

    private function headers(): array
    {
        return ['X-Store-Id' => (string) $this->store->id, 'X-Device-UUID' => 'uuid_po_c01'];
    }

    private function fy(): string
    {
        return app(\App\Services\DocumentNumbering\FinancialYearResolver::class)->resolve($this->store->id, now());
    }

    private function financialYear(): string
    {
        $now = now();
        $startYear = $now->month >= 4 ? $now->year : $now->year - 1;

        return substr((string) $startYear, -2) . '-' . substr((string) ($startYear + 1), -2);
    }

    private function orderPayload(array $overrides = []): array
    {
        return array_merge([
            'external_id' => 'po_till_1',
            'supplier_id' => $this->supplier->id,
            'supplier_name' => $this->supplier->name,
            'po_date' => now()->toDateString(),
            'expected_delivery_date' => now()->addDays(5)->toDateString(),
            'notes' => 'Deliver to back gate',
            'items' => [[
                'product_id' => 'prod_ext_5',
                'product_name' => 'Coconut Oil 500ml',
                'hsn_code' => '1513',
                'ordered_qty' => 12,
                'purchase_rate' => 85,
                'gst_percent' => 5,
            ]],
        ], $overrides);
    }

    private function bookOrder(array $payload)
    {
        return $this->withHeaders($this->headers())->postJson('/api/purchase-orders', $payload);
    }

    public function test_the_server_numbers_the_order_the_till_raises(): void
    {
        $res = $this->bookOrder($this->orderPayload());

        $this->assertSame(201, $res->getStatusCode(), 'door said: ' . json_encode($res->json()));
        $res->assertStatus(201)
            ->assertJsonPath('success', true)
            ->assertJsonPath('purchase_order.module_key', 'purchase_order')
            ->assertJsonPath('purchase_order.status', 'pending');

        $this->assertSame($this->docNo('PO', $this->fy(), 1), $res->json('purchase_order.invoice_number'));
        $this->assertSame((int) $this->store->id, (int) $res->json('purchase_order.store_id'));
        $this->assertEqualsWithDelta(1071.00, (float) $res->json('purchase_order.grand_total'), 0.01);

        $order = Purchase::find($res->json('purchase_order.id'));
        $this->assertNotNull($order);
        $this->assertSame('po_till_1', $order->external_id);

        $item = $order->items()->first();
        $this->assertSame((int) $this->product->id, (int) $item->product_id);
        $this->assertEqualsWithDelta(12.0, (float) $item->qty, 0.01);
        $this->assertEqualsWithDelta(0.0, (float) $item->received_qty, 0.01);
    }

    public function test_a_till_named_number_never_replaces_the_series(): void
    {
        $res = $this->bookOrder($this->orderPayload(['po_number' => 'PO-FAKE-9999']));

        $res->assertStatus(201);
        $this->assertSame($this->docNo('PO', $this->fy(), 1), $res->json('purchase_order.invoice_number'));
        $this->assertDatabaseMissing('purchases', ['invoice_number' => 'PO-FAKE-9999']);
    }

    public function test_the_next_order_continues_the_store_series(): void
    {
        $this->bookOrder($this->orderPayload())->assertStatus(201);

        $second = $this->bookOrder($this->orderPayload(['external_id' => 'po_till_2']));
        $second->assertStatus(201);

        $this->assertSame($this->docNo('PO', $this->fy(), 2), $second->json('purchase_order.invoice_number'));
    }

    public function test_a_requisition_draws_its_own_pr_series(): void
    {
        $res = $this->bookOrder($this->orderPayload(['module_key' => 'pr']));

        $res->assertStatus(201)
            ->assertJsonPath('purchase_order.module_key', 'order')
            ->assertJsonPath('purchase_order.status', 'draft');

        $this->assertSame($this->docNo('PRQ', $this->fy(), 1), $res->json('purchase_order.invoice_number'));
    }

    public function test_a_replay_of_the_same_order_is_one_row(): void
    {
        $payload = $this->orderPayload();

        $first = $this->bookOrder($payload);
        $first->assertStatus(201);

        $again = $this->bookOrder($payload);
        $again->assertStatus(201)
            ->assertJsonPath('replayed', true)
            ->assertJsonPath('purchase_order.id', $first->json('purchase_order.id'));

        $this->assertSame(1, Purchase::where('store_id', $this->store->id)->count());
    }

    public function test_a_body_store_id_cannot_file_the_order_elsewhere(): void
    {
        $res = $this->bookOrder($this->orderPayload(['store_id' => $this->other->id]));

        $res->assertStatus(201);
        $this->assertSame((int) $this->store->id, (int) $res->json('purchase_order.store_id'));
        $this->assertSame(0, Purchase::where('store_id', $this->other->id)->count());
    }

    public function test_a_supplier_of_another_store_is_refused_by_name(): void
    {
        $foreign = Party::create([
            'store_id' => $this->other->id,
            'name' => 'Tamil Trader',
            'type' => 'supplier',
            'is_active' => true,
        ]);

        $this->bookOrder($this->orderPayload([
            'external_id' => 'po_till_foreign',
            'supplier_id' => $foreign->id,
            'supplier_name' => 'Tamil Trader',
        ]))->assertStatus(422);
    }

    public function test_an_order_needs_a_line(): void
    {
        $this->bookOrder($this->orderPayload(['items' => []]))->assertStatus(422);
    }

    public function test_the_till_lists_only_its_own_store_orders(): void
    {
        $this->bookOrder($this->orderPayload())->assertStatus(201);

        Purchase::create([
            'store_id' => $this->other->id,
            'supplier_name' => 'Other Depot',
            'invoice_number' => 'PO-' . $this->financialYear() . '-7001',
            'invoice_date' => now()->toDateString(),
            'module_key' => 'purchase_order',
            'grand_total' => 500,
            'status' => 'pending',
        ]);

        $list = $this->withHeaders($this->headers())->getJson('/api/purchase-orders');

        $list->assertStatus(200);
        $numbers = array_column($list->json('data'), 'invoice_number');
        $this->assertContains($this->docNo('PO', $this->fy(), 1), $numbers);
        $this->assertNotContains('PO-' . $this->financialYear() . '-7001', $numbers);
        $this->assertEqualsWithDelta(12.0, (float) $list->json('data.0.items.0.ordered_qty'), 0.01);
    }

    public function test_an_order_stays_out_of_the_inward_bill_list(): void
    {
        $this->bookOrder($this->orderPayload())->assertStatus(201);

        $purchases = $this->withHeaders($this->headers())->getJson('/api/purchases?module=purchases');

        $purchases->assertStatus(200);
        foreach ($purchases->json('data') as $row) {
            $this->assertNotSame($this->docNo('PO', $this->fy(), 1), $row['invoice_number']);
        }
    }
}
