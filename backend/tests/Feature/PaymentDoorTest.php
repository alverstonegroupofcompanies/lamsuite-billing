<?php

namespace Tests\Feature;

use App\Models\CustomerPayment;
use App\Models\Invoice;
use App\Models\Party;
use App\Models\Purchase;
use App\Models\Store;
use App\Models\SupplierPayment;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T2.5 / DOC-001 — a receipt and a supplier payment are numbered documents in
 * their own series, filed to the store the caller is authorised for.
 */
class PaymentDoorTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Party $customer;
    private Party $supplier;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Payment Door Store',
            'code' => 'PAY-01',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->customer = Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'Door Customer',
            'opening_balance' => 0,
            'current_balance' => 900,
            'is_active' => true,
        ]);

        $this->supplier = Party::create([
            'store_id' => $this->store->id,
            'type' => 'supplier',
            'name' => 'Door Supplier',
            'opening_balance' => 0,
            'current_balance' => 900,
            'is_active' => true,
        ]);
    }

    public function test_a_customer_receipt_takes_the_receipt_series_number(): void
    {
        $res = $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/payments/customer', [
                'store_id' => $this->store->id,
                'customer_id' => $this->customer->id,
                'amount' => 400,
                'payment_mode' => 'Cash',
            ])
            ->assertCreated();

        $number = (string) $res->json('payment.document_number');
        $this->assertMatchesRegularExpression('#^RCP/\d{4}-\d{2}/0001$#', $number);

        $payment = CustomerPayment::firstOrFail();
        $this->assertSame($number, $payment->document_number);
        $this->assertSame(500.0, (float) $this->customer->fresh()->current_balance);

        $registry = DB::table('document_numbers')
            ->where('store_id', $this->store->id)
            ->where('doc_type', 'customer_receipt')
            ->where('serial', 1)
            ->first();
        $this->assertNotNull($registry);
        $this->assertSame('customer_payments', $registry->document_table);
        $this->assertSame($payment->id, (int) $registry->document_id);
    }

    public function test_a_supplier_payment_takes_the_payment_series_number(): void
    {
        $res = $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/payments/supplier', [
                'store_id' => $this->store->id,
                'supplier_id' => $this->supplier->id,
                'amount' => 250,
                'payment_mode' => 'Bank Transfer',
            ])
            ->assertCreated();

        $number = (string) $res->json('payment.document_number');
        $this->assertMatchesRegularExpression('#^PAY/\d{4}-\d{2}/0001$#', $number);

        $payment = SupplierPayment::firstOrFail();
        $this->assertSame($number, $payment->document_number);
        $this->assertSame(650.0, (float) $this->supplier->fresh()->current_balance);
    }

    public function test_the_receipt_answer_carries_the_settled_balance_and_the_bill_it_paid(): void
    {
        $invoice = Invoice::create([
            'store_id' => $this->store->id,
            'module_key' => 'invoice',
            'invoice_number' => 'INV-PAY-DOOR-1',
            'invoice_date' => now()->toDateString(),
            'customer_id' => $this->customer->id,
            'customer_name' => $this->customer->name,
            'subtotal' => 900,
            'taxable_subtotal' => 900,
            'grand_total' => 900,
            'paid_amount' => 0,
            'status' => 'issued',
            'store_state_code' => '32',
        ]);

        $res = $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/payments/customer', [
                'customer_id' => $this->customer->id,
                'amount' => 400,
                'payment_mode' => 'Cash',
                'allocations' => [['invoice_id' => $invoice->id, 'amount' => 400]],
            ])
            ->assertCreated();

        // The till mirrors the settled balance and the settled bill off this answer.
        $this->assertSame(500.0, (float) $res->json('payment.new_balance'));
        $this->assertSame($invoice->id, (int) $res->json('payment.allocations.0.document_id'));
        $this->assertSame(400.0, (float) $res->json('payment.allocations.0.amount'));
        $this->assertSame(400.0, (float) $invoice->fresh()->paid_amount);
    }

    public function test_the_supplier_answer_carries_the_settled_balance_and_the_bill_it_paid(): void
    {
        $bill = Purchase::create([
            'store_id' => $this->store->id,
            'module_key' => 'purchase',
            'invoice_number' => 'PB-PAY-DOOR-1',
            'invoice_date' => now()->toDateString(),
            'supplier_id' => $this->supplier->id,
            'supplier_name' => $this->supplier->name,
            'grand_total' => 900,
            'paid_amount' => 0,
            'status' => 'received',
        ]);

        $res = $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/payments/supplier', [
                'supplier_id' => $this->supplier->id,
                'amount' => 250,
                'payment_mode' => 'Bank Transfer',
                'allocations' => [['purchase_id' => $bill->id, 'amount' => 250]],
            ])
            ->assertCreated();

        $this->assertSame(650.0, (float) $res->json('payment.new_balance'));
        $this->assertSame($bill->id, (int) $res->json('payment.allocations.0.document_id'));
        $this->assertSame(250.0, (float) $bill->fresh()->paid_amount);
    }

    public function test_a_lost_answer_can_be_asked_about_and_names_the_receipt(): void
    {
        $this->withHeader('X-Store-Id', $this->store->id)
            ->withHeader('X-Idempotency-Key', 'pay-door-retry-1')
            ->postJson('/api/payments/customer', [
                'customer_id' => $this->customer->id,
                'amount' => 100,
                'payment_mode' => 'Cash',
            ])
            ->assertCreated();

        $payment = CustomerPayment::firstOrFail();

        $this->withHeader('X-Store-Id', $this->store->id)
            ->getJson('/api/writes/pay-door-retry-1')
            ->assertOk()
            ->assertJsonPath('status', 'saved')
            ->assertJsonPath('document.table', 'customer_payments')
            ->assertJsonPath('document.id', $payment->id)
            ->assertJsonPath('document.number', $payment->document_number);
    }

    public function test_the_receipt_is_filed_to_the_authenticated_store_not_the_body(): void
    {
        $other = Store::create([
            'name' => 'Other Payment Store',
            'code' => 'PAY-02',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/payments/customer', [
                'store_id' => $other->id,
                'customer_id' => $this->customer->id,
                'amount' => 100,
                'payment_mode' => 'Cash',
            ])
            ->assertCreated();

        $payment = CustomerPayment::firstOrFail();
        $this->assertSame($this->store->id, (int) $payment->store_id);
        $this->assertSame(0, CustomerPayment::where('store_id', $other->id)->count());
        $this->assertSame(0, DB::table('document_numbers')->where('store_id', $other->id)->count());
    }
}
