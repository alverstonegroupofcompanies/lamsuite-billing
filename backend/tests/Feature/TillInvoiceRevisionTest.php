<?php

namespace Tests\Feature;

use App\Models\Counter;
use App\Models\Invoice;
use App\Models\InvoiceItem;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * ONL-001: a bill the till already filed is revised by the server. The till sends
 * the lines it changed; the server re-prices them, moves the stock that differs,
 * keeps the number and the date it issued, and answers with the bill as filed.
 */
class TillInvoiceRevisionTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Store $other;
    private Counter $counter;
    private Product $product;
    private ProductBatch $batch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Revision Store',
            'code' => 'RVN1',
            'gst_type' => 'regular',
            'tax_mode' => 'exclusive',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->other = Store::create([
            'name' => 'Other Revision Store',
            'code' => 'RVN2',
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
            'device_uuid' => 'uuid_rvn_c01',
            'unlock_pin_hash' => Hash::make('1234'),
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Hand Sanitizer 500ml',
            'external_id' => 'prod_ext_7',
            'hsn_code' => '3401',
            'current_stock' => 20,
            'mrp' => 150.00,
            'sel_rate' => 100.00,
            'gst_percent' => 12.00,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'BCH-RVN-1',
            'expiry_date' => '2028-01-01',
            'stock_qty' => 20,
            'mrp' => 150.00,
            'selling_rate' => 100.00,
        ]);
    }

    private function headers(?Store $store = null): array
    {
        return [
            'X-Store-Id' => (string) ($store ?? $this->store)->id,
            'X-Device-UUID' => 'uuid_rvn_c01',
        ];
    }

    private function line(float $qty = 2.0): array
    {
        return [
            'product_id' => $this->product->id,
            'product_name' => $this->product->name,
            'batch_id' => $this->batch->id,
            'batch_no' => $this->batch->batch_no,
            'expiry_date' => '2028-01-01',
            'qty' => $qty,
            'loose_qty' => 0,
            'units_per_pack' => 1,
            'unit_price' => 100.00,
            'mrp' => 150.00,
            'gst_percent' => 12.00,
            'discount_percent' => 0,
            'discount_amount' => 0,
            'taxable_amount' => round($qty * 100, 2),
            'tax_amount' => round($qty * 100 * 0.12, 2),
            'total_amount' => round($qty * 112, 2),
        ];
    }

    /** Files a bill the way the till does and returns the server's row. */
    private function fileBill(array $lines, string $externalId = 'rvn_till_1'): Invoice
    {
        $totals = array_sum(array_column($lines, 'total_amount'));
        $tax = array_sum(array_column($lines, 'tax_amount'));

        $response = $this->withHeaders($this->headers())
            ->postJson('/api/invoices', [
                'external_id' => $externalId,
                'counter_code' => 'C01',
                'customer_name' => 'Walk-in Customer',
                'payment_mode' => 'Cash',
                'grand_total' => $totals,
                'taxable_subtotal' => round($totals - $tax, 2),
                'tax_total' => $tax,
                'paid_amount' => $totals,
                'items' => $lines,
            ], ['X-Idempotency-Key' => $externalId]);

        $response->assertStatus(201);

        return Invoice::with('items')->findOrFail((int) $response->json('invoice.id'));
    }

    public function test_a_revision_is_repriced_by_the_server_and_keeps_its_number(): void
    {
        $invoice = $this->fileBill([$this->line(2)]);
        $number = $invoice->invoice_number;

        $response = $this->withHeaders($this->headers())
            ->putJson("/api/invoices/{$invoice->id}", [
                'payment_mode' => 'Cash',
                'grand_total' => 224.00,
                'taxable_subtotal' => 200.00,
                'tax_total' => 24.00,
                'paid_amount' => 112.00,
                'items' => [$this->line(1)],
            ], ['X-Idempotency-Key' => "rvn_put_{$invoice->id}_1"]);

        $response->assertStatus(200)
            ->assertJsonPath('success', true)
            ->assertJsonPath('invoice.invoice_number', $number);

        $fresh = $invoice->fresh(['items']);
        $this->assertSame(1, $fresh->items->count());
        $this->assertSame(112.00, round((float) $fresh->grand_total, 2));
        $this->assertSame($number, $fresh->invoice_number);
        $this->assertSame($invoice->invoice_date->toDateString(), $fresh->invoice_date->toDateString());
    }

    public function test_a_revision_moves_only_the_stock_that_changed(): void
    {
        $invoice = $this->fileBill([$this->line(2)]);
        $this->assertSame(18.0, round((float) $this->batch->fresh()->stock_qty, 3));

        $this->withHeaders($this->headers())
            ->putJson("/api/invoices/{$invoice->id}", [
                'payment_mode' => 'Cash',
                'grand_total' => 336.00,
                'taxable_subtotal' => 300.00,
                'tax_total' => 36.00,
                'paid_amount' => 336.00,
                'items' => [$this->line(3)],
            ], ['X-Idempotency-Key' => "rvn_put_{$invoice->id}_2"])
            ->assertStatus(200);

        $this->assertSame(17.0, round((float) $this->batch->fresh()->stock_qty, 3));
        $this->assertSame(1, InvoiceItem::where('invoice_id', $invoice->id)->count());
    }

    public function test_a_revision_the_same_key_twice_lands_once(): void
    {
        $invoice = $this->fileBill([$this->line(2)]);
        $payload = [
            'payment_mode' => 'Cash',
            'grand_total' => 112.00,
            'taxable_subtotal' => 100.00,
            'tax_total' => 12.00,
            'paid_amount' => 112.00,
            'items' => [$this->line(1)],
        ];

        $this->withHeaders($this->headers())
            ->putJson("/api/invoices/{$invoice->id}", $payload, ['X-Idempotency-Key' => 'rvn_replay_1'])
            ->assertStatus(200);

        $afterFirst = round((float) $this->batch->fresh()->stock_qty, 3);

        $this->withHeaders($this->headers())
            ->putJson("/api/invoices/{$invoice->id}", $payload, ['X-Idempotency-Key' => 'rvn_replay_1'])
            ->assertStatus(200);

        $this->assertSame($afterFirst, round((float) $this->batch->fresh()->stock_qty, 3));
        $this->assertSame(112.00, round((float) $invoice->fresh()->grand_total, 2));
    }

    public function test_a_cancelled_bill_is_not_revised(): void
    {
        $invoice = $this->fileBill([$this->line(2)]);
        $invoice->update(['status' => 'cancelled']);

        $this->withHeaders($this->headers())
            ->putJson("/api/invoices/{$invoice->id}", [
                'items' => [$this->line(1)],
            ], ['X-Idempotency-Key' => 'rvn_cancelled_1'])
            ->assertStatus(422);

        $this->assertSame(224.00, round((float) $invoice->fresh()->grand_total, 2));
    }

    public function test_a_bill_of_another_store_is_not_reachable(): void
    {
        $foreign = Invoice::create([
            'store_id' => $this->other->id,
            'counter_id' => $this->counter->id,
            'counter_code' => 'C01',
            'invoice_number' => 'INV-OTHER-1',
            'invoice_date' => now()->toDateString(),
            'customer_name' => 'Someone Else',
            'payment_mode' => 'Cash',
            'subtotal' => 100,
            'taxable_subtotal' => 100,
            'tax_total' => 12,
            'grand_total' => 112,
            'paid_amount' => 112,
            'status' => 'completed',
            'module_key' => 'invoice',
        ]);

        $this->withHeaders($this->headers())
            ->putJson("/api/invoices/{$foreign->id}", [
                'items' => [$this->line(1)],
            ], ['X-Idempotency-Key' => 'rvn_foreign_1'])
            ->assertStatus(404);
    }

    public function test_a_counter_without_edit_permission_is_refused_the_revision(): void
    {
        $invoice = $this->fileBill([$this->line(2)]);

        $this->counter->update([
            'permission_profile' => [
                'version' => 1,
                'modules' => ['pos', 'bills'],
                'edits' => ['allowed' => false],
            ],
            'permission_profile_version' => 1,
        ]);

        $response = $this->withHeaders($this->headers())
            ->putJson("/api/invoices/{$invoice->id}", [
                'items' => [$this->line(1)],
            ], ['X-Idempotency-Key' => 'rvn_denied_1']);

        $response->assertStatus(403);
        $this->assertSame(224.00, round((float) $invoice->fresh()->grand_total, 2));
    }

    public function test_a_revision_addresses_the_bill_by_the_till_s_own_key(): void
    {
        $invoice = $this->fileBill([$this->line(2)], 'rvn_ext_key');

        $this->withHeaders($this->headers())
            ->putJson('/api/invoices/rvn_ext_key', [
                'payment_mode' => 'Cash',
                'grand_total' => 112.00,
                'taxable_subtotal' => 100.00,
                'tax_total' => 12.00,
                'paid_amount' => 112.00,
                'items' => [$this->line(1)],
            ], ['X-Idempotency-Key' => 'rvn_by_external_1'])
            ->assertStatus(200)
            ->assertJsonPath('invoice.id', $invoice->id);

        $this->assertSame(112.00, round((float) $invoice->fresh()->grand_total, 2));
    }

    private function customerWithCredit(float $balance): \App\Models\Party
    {
        return \App\Models\Party::create([
            'store_id' => $this->store->id, 'type' => 'customer', 'name' => 'Wallet Ravi',
            'phone' => '9000000001', 'current_balance' => $balance, 'credit_limit' => 100000, 'is_active' => true,
        ]);
    }

    private function fileTendered(\App\Models\Party $customer, string $mode): Invoice
    {
        $response = $this->withHeaders($this->headers())
            ->postJson('/api/invoices', [
                'external_id' => 'rvn_tender_1', 'counter_code' => 'C01',
                'customer_id' => $customer->id, 'customer_name' => $customer->name,
                'payment_mode' => $mode, 'grand_total' => 224, 'taxable_subtotal' => 200, 'tax_total' => 24,
                'paid_amount' => $mode === 'Credit' ? 0 : 224,
                'payments' => [['mode' => $mode, 'amount' => 224]],
                'items' => [$this->line(2)],
            ], ['X-Idempotency-Key' => 'rvn_tender_1']);
        $this->assertSame(201, $response->status(), $response->getContent());

        return Invoice::findOrFail((int) $response->json('invoice.id'));
    }

    private function reviseTendered(Invoice $invoice, string $mode, int $qty, string $key): void
    {
        $this->withHeaders($this->headers())
            ->putJson("/api/invoices/{$invoice->id}", [
                'payment_mode' => $mode, 'grand_total' => $qty * 112, 'taxable_subtotal' => $qty * 100,
                'tax_total' => $qty * 12, 'paid_amount' => $mode === 'Credit' ? 0 : $qty * 112,
                'payments' => [['mode' => $mode, 'amount' => $qty * 112]],
                'items' => [$this->line($qty)],
            ], ['X-Idempotency-Key' => $key])
            ->assertStatus(200);
    }

    public function test_revising_a_wallet_bill_moves_the_wallet_with_it(): void
    {
        $customer = $this->customerWithCredit(-500);
        \App\Models\CustomerPayment::create([
            'store_id' => $this->store->id, 'customer_id' => $customer->id, 'amount' => 500,
            'payment_mode' => 'Cash', 'payment_date' => now()->toDateString(),
        ]);
        $invoice = $this->fileTendered($customer, 'Wallet');
        $this->assertEquals(-276.0, (float) $customer->fresh()->current_balance);

        $this->reviseTendered($invoice, 'Wallet', 1, 'rvn_w1');
        $this->assertEquals(-388.0, (float) $customer->fresh()->current_balance);

        // A different total: a re-send with the same one keeps the tender already collected.
        $this->reviseTendered($invoice, 'Cash', 2, 'rvn_w2');
        $this->assertEquals(-500.0, (float) $customer->fresh()->current_balance);
    }

    public function test_a_bill_revised_twice_and_cancelled_leaves_the_account_where_it_began(): void
    {
        $this->mock(\App\Services\Sales\InvoiceApprovalService::class)
            ->shouldReceive('consume')->andReturn(new \App\Models\InvoiceApproval());
        $customer = $this->customerWithCredit(0);
        $invoice = $this->fileTendered($customer, 'Credit');

        $this->reviseTendered($invoice, 'Credit', 1, 'rvn_c1');
        $this->reviseTendered($invoice, 'Credit', 3, 'rvn_c2');
        $this->assertEquals(336.0, (float) $customer->fresh()->current_balance);

        app(\App\Services\Sales\InvoiceCancellationService::class)->cancel($invoice->fresh(), 'test cancel');

        $this->assertEquals(0.0, (float) $customer->fresh()->current_balance);
    }
}
