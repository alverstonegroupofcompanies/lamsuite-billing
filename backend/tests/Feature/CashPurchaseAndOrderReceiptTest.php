<?php

namespace Tests\Feature;

use App\Models\Party;
use App\Models\Product;
use App\Models\Purchase;
use App\Models\PurchaseItem;
use App\Models\Store;
use App\Models\SupplierPayment;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** A cash bill is paid as it is filed; a bill received against an order closes the order. */
class CashPurchaseAndOrderReceiptTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Party $supplier;
    private Product $product;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Cash Pharmacy', 'code' => 'CSH01', 'store_type' => 'pharmacy',
            'state_code' => '32', 'is_active' => true,
        ]);
        Sanctum::actingAs(User::create([
            'name' => 'Owner', 'email' => 'owner@cash.in', 'password' => bcrypt('secret-pass'),
            'role' => 'store_owner', 'store_id' => $this->store->id,
        ]));
        $this->supplier = Party::create([
            'store_id' => $this->store->id, 'type' => 'supplier', 'name' => 'Cash Distributors',
            'current_balance' => 0,
        ]);
        $this->product = Product::create([
            'store_id' => $this->store->id, 'name' => 'Dolo 650', 'units_per_pack' => 15,
            'current_stock' => 0, 'mrp' => 33.6, 'sel_rate' => 30,
        ]);
    }

    private function file(array $overrides = [], int $packs = 10): Purchase
    {
        $response = $this->postJson('/api/purchases', array_merge([
            'store_id' => $this->store->id,
            'external_id' => 'pb_' . uniqid(),
            'supplier_id' => $this->supplier->id,
            'supplier_name' => $this->supplier->name,
            'invoice_number' => 'SUP-' . uniqid(),
            'invoice_date' => now()->toDateString(),
            'lines' => [[
                'product_id' => $this->product->id, 'product_name' => 'Dolo 650',
                'batch_no' => 'B1', 'expiry_date' => '2028-12-31',
                'pack_qty' => $packs, 'units_per_pack' => 15,
                'purchase_rate' => 10, 'gst_percent' => 0,
            ]],
        ], $overrides))->assertCreated();

        return Purchase::findOrFail($response->json('purchase.id'));
    }

    private function order(): Purchase
    {
        $order = Purchase::create([
            'store_id' => $this->store->id, 'supplier_id' => $this->supplier->id,
            'supplier_name' => $this->supplier->name, 'invoice_number' => 'PO-1',
            'invoice_date' => now()->toDateString(), 'module_key' => 'purchase_order',
            'grand_total' => 100, 'status' => 'pending',
        ]);
        PurchaseItem::create([
            'purchase_id' => $order->id, 'product_id' => $this->product->id,
            'product_name' => 'Dolo 650', 'qty' => 10, 'received_qty' => 0,
            'purchase_rate' => 10, 'gst_percent' => 0,
        ]);

        return $order;
    }

    private function balance(): float
    {
        return (float) $this->supplier->fresh()->current_balance;
    }

    public function test_a_cash_bill_is_paid_and_leaves_the_supplier_balance_alone(): void
    {
        $bill = $this->file(['payment_type' => 'cash']);

        $this->assertEquals(100.0, (float) $bill->paid_amount);
        $this->assertEquals(0.0, $this->balance());
        $payment = SupplierPayment::sole();
        $this->assertEquals(100.0, (float) $payment->amount);
        $this->assertSame('Cash', $payment->payment_mode);
    }

    public function test_a_credit_bill_stays_owed(): void
    {
        $bill = $this->file(['payment_type' => 'credit']);

        $this->assertEquals(0.0, (float) $bill->paid_amount);
        $this->assertEquals(100.0, $this->balance());
        $this->assertSame(0, SupplierPayment::count());
    }

    public function test_cancelling_a_cash_bill_takes_its_payment_with_it(): void
    {
        $bill = $this->file(['payment_type' => 'cash']);

        $this->postJson("/api/purchases/{$bill->id}/cancel", ['store_id' => $this->store->id])->assertOk();

        $this->assertEquals(0.0, $this->balance());
        $this->assertSame(0, SupplierPayment::count());
        $this->assertEquals(0.0, (float) $bill->fresh()->paid_amount);
    }

    public function test_revising_a_cash_bill_to_credit_makes_it_owed(): void
    {
        $bill = $this->file(['payment_type' => 'cash']);

        $this->putJson("/api/purchases/{$bill->id}", [
            'store_id' => $this->store->id, 'payment_type' => 'credit',
        ])->assertOk();

        $this->assertEquals(100.0, $this->balance());
        $this->assertSame(0, SupplierPayment::count());
        $this->assertEquals(0.0, (float) $bill->fresh()->paid_amount);
    }

    public function test_receiving_an_order_stocks_whole_packs_and_closes_it(): void
    {
        $order = $this->order();

        $bill = $this->file(['po_id' => (string) $order->id]);

        $this->assertEquals(150.0, (float) $this->product->fresh()->current_stock);
        $this->assertSame('completed', $order->fresh()->status);
        $this->assertEquals(10.0, (float) $order->items()->sole()->received_qty);

        $this->postJson("/api/purchases/{$bill->id}/cancel", ['store_id' => $this->store->id])->assertOk();

        $this->assertSame('pending', $order->fresh()->status);
        $this->assertEquals(0.0, (float) $order->items()->sole()->received_qty);
    }

    public function test_a_short_delivery_leaves_the_order_partly_received(): void
    {
        $order = $this->order();

        $this->file(['po_id' => (string) $order->id], 4);

        $this->assertSame('partially_received', $order->fresh()->status);
        $this->assertEquals(4.0, (float) $order->items()->sole()->received_qty);
    }

    public function test_the_panels_goods_receipt_stocks_whole_packs(): void
    {
        $order = $this->order();
        User::query()->update(['role' => 'super_admin']);
        Sanctum::actingAs(User::query()->first());

        $this->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->postJson("/api/admin/purchase-orders/{$order->id}/receive")
            ->assertCreated();

        $this->assertEquals(150.0, (float) $this->product->fresh()->current_stock);
        $this->assertSame('completed', $order->fresh()->status);
    }

    public function test_packs_received_before_bills_named_their_order_still_count(): void
    {
        $order = $this->order();
        $order->items()->update(['received_qty' => 6]);
        $order->update(['status' => 'partially_received']);
        (require database_path('migrations/2026_12_31_100000_keep_earlier_order_receipts.php'))->up();

        $bill = $this->file(['po_id' => (string) $order->id], 4);

        $this->assertEquals(10.0, (float) $order->items()->first()->received_qty);
        $this->assertSame('completed', $order->fresh()->status);

        $this->postJson("/api/purchases/{$bill->id}/cancel", ['store_id' => $this->store->id])->assertOk();

        $this->assertEquals(6.0, (float) $order->items()->first()->received_qty);
        $this->assertSame('partially_received', $order->fresh()->status);
    }
}
