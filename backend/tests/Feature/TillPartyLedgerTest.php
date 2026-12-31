<?php

namespace Tests\Feature;

use App\Models\CustomerPayment;
use App\Models\Invoice;
use App\Models\Party;
use App\Models\PaymentAllocation;
use App\Models\Purchase;
use App\Models\Store;
use App\Models\SupplierPayment;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T3.3 / ONL-001 — the party ledger the counter opens is the store's statement.
 *
 * The modal used to build its own book from the till's copies of invoices, receipts, purchases and
 * its own `party_ledger_entries`, so a counter saw only what it had sold and ran its own balance.
 * The store already keeps one ledger per party for its reports; this door hands the same rows to the
 * counter, with the party's opening balance in front of them.
 */
class TillPartyLedgerTest extends TestCase
{
    use RefreshDatabase;

    private Store $storeA;
    private Store $storeB;
    private Party $city;
    private Party $coastal;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->storeB = Store::create(['name' => 'Store B', 'code' => 'STB', 'state_code' => '29', 'is_active' => true]);
        $this->storeA = Store::create(['name' => 'Store A', 'code' => 'STA', 'state_code' => '32', 'is_active' => true]);

        $this->city = Party::create([
            'store_id' => $this->storeA->id,
            'type' => 'customer',
            'name' => 'City Medicals',
            'phone' => '9999000011',
            'opening_balance' => 500,
            'current_balance' => 830,
            'is_active' => true,
        ]);

        $this->coastal = Party::create([
            'store_id' => $this->storeA->id,
            'type' => 'customer',
            'name' => 'Coastal Traders',
            'phone' => '9999000022',
            'opening_balance' => 0,
            'current_balance' => 0,
            'is_active' => true,
        ]);
    }

    private function till(): static
    {
        return $this->withHeaders(['X-Store-Id' => (string) $this->storeA->id]);
    }

    private function ledger(string $key): \Illuminate\Testing\TestResponse
    {
        return $this->till()->getJson('/api/till/masters/parties/' . rawurlencode($key) . '/ledger');
    }

    /** @return list<array{0:string,1:string,2:string,3:float,4:float,5:float}> */
    private function shape(array $rows): array
    {
        return array_map(
            fn (array $r) => [$r['date'], $r['type'], $r['doc_number'], (float) $r['debit'], (float) $r['credit'], (float) $r['running_balance']],
            $rows
        );
    }

    private function bill(string $number, string $date, float $grand, array $over = []): Invoice
    {
        return Invoice::create(array_merge([
            'store_id' => $this->storeA->id,
            'module_key' => 'invoice',
            'invoice_number' => $number,
            'invoice_date' => $date,
            'customer_id' => $this->city->id,
            'customer_name' => $this->city->name,
            'subtotal' => $grand,
            'tax_total' => 0,
            'grand_total' => $grand,
            'paid_amount' => 0,
            'payment_mode' => 'Credit',
            'status' => 'issued',
        ], $over));
    }

    private function purchase(string $number, string $date, float $grand, float $paid, array $over = []): Purchase
    {
        $supplier = Party::firstOrCreate(['store_id' => $this->storeA->id, 'name' => 'Coastal Suppliers'], [
            'type' => 'supplier',
            'phone' => '9999000033',
            'opening_balance' => 1000,
            'current_balance' => 2500,
            'is_active' => true,
        ]);

        return Purchase::create(array_merge([
            'store_id' => $this->storeA->id,
            'supplier_id' => $supplier->id,
            'supplier_name' => $supplier->name,
            'module_key' => 'purchase',
            'document_number' => $number,
            'invoice_number' => $number,
            'invoice_date' => $date,
            'subtotal' => $grand,
            'tax_total' => 0,
            'grand_total' => $grand,
            'paid_amount' => $paid,
            'status' => 'received',
        ], $over));
    }

    private function supplierId(): int
    {
        return (int) Party::where('store_id', $this->storeA->id)->where('name', 'Coastal Suppliers')->value('id');
    }

    public function test_a_customers_statement_is_the_stores_ledger_with_its_owning_balance_in_front(): void
    {
        // ₹1,000 billed, ₹600 of it collected: ₹400 taken at the counter, ₹200 by a filed receipt.
        $bill = $this->bill('INV-A', '2026-11-01', 1000, ['paid_amount' => 600]);
        $receipt = CustomerPayment::create([
            'store_id' => $this->storeA->id,
            'customer_id' => $this->city->id,
            'amount' => 200,
            'payment_mode' => 'UPI',
            'payment_date' => '2026-11-10',
            'document_number' => 'RCT-1',
        ]);
        PaymentAllocation::create([
            'store_id' => $this->storeA->id,
            'payment_type' => PaymentAllocation::TYPE_CUSTOMER_PAYMENT,
            'payment_id' => $receipt->id,
            'document_type' => PaymentAllocation::DOCUMENT_INVOICE,
            'document_id' => $bill->id,
            'amount' => 200,
        ]);
        $this->bill('CN-1', '2026-11-15', 118, ['module_key' => 'credit_note', 'original_invoice_number' => 'INV-A']);

        // Neither a quotation nor a cancelled bill is money anyone owes.
        $this->bill('QT-1', '2026-11-02', 5000, ['module_key' => 'quotation']);
        $this->bill('INV-GONE', '2026-11-03', 9999, ['status' => 'cancelled']);

        $res = $this->ledger((string) $this->city->id)->assertOk();

        $this->assertSame(500.0, (float) $res->json('opening_balance'));
        $this->assertSame(
            [
                ['2026-11-01', 'Invoice', 'INV-A', 1000.0, 0.0, 1500.0],
                ['2026-11-01', 'Payment', 'RCPT-INV-A', 0.0, 400.0, 1100.0],
                ['2026-11-10', 'Payment', 'RCT-1', 0.0, 200.0, 900.0],
                ['2026-11-15', 'Credit Note', 'CN-1', 0.0, 118.0, 782.0],
            ],
            $this->shape($res->json('rows'))
        );
        $this->assertSame(782.0, (float) $res->json('closing_balance'));
        // The account's own figure travels beside the statement; the two need not agree.
        $this->assertSame(830.0, (float) $res->json('party.current_balance'));
        $this->assertSame('City Medicals', $res->json('party.name'));
    }

    public function test_the_statement_of_a_supplier_runs_the_other_way(): void
    {
        $this->purchase('PUR-1', '2026-10-05', 5000, 1000, ['supplier_invoice_no' => 'SUP-77']);
        $this->purchase('PRN-1', '2026-11-10', 500, 0, ['module_key' => 'purchase_return']);
        $this->purchase('PO-1', '2026-11-11', 999, 0, ['module_key' => 'purchase_order']);
        $this->purchase('PUR-2', '2026-11-12', 777, 0, ['status' => 'cancelled']);
        SupplierPayment::create([
            'store_id' => $this->storeA->id,
            'supplier_id' => $this->supplierId(),
            'amount' => 2000,
            'payment_mode' => 'NEFT',
            'payment_date' => '2026-11-20',
            'document_number' => 'PAY-1',
        ]);

        $supplier = Party::where('store_id', $this->storeA->id)->where('name', 'Coastal Suppliers')->firstOrFail();
        $supplier->update(['meta' => ['credit_period_days' => 45]]);

        $res = $this->ledger((string) $this->supplierId())->assertOk();

        $this->assertSame(1000.0, (float) $res->json('opening_balance'));
        $this->assertSame(
            [
                ['2026-10-05', 'Purchase Bill', 'SUP-77', 0.0, 5000.0, 6000.0],
                ['2026-10-05', 'Payment', 'PAY-PUR-1', 1000.0, 0.0, 5000.0],
                ['2026-11-10', 'Debit Note', 'PRN-1', 500.0, 0.0, 4500.0],
                ['2026-11-20', 'Payment', 'PAY-1', 2000.0, 0.0, 2500.0],
            ],
            $this->shape($res->json('rows'))
        );
        $this->assertSame(2500.0, (float) $res->json('closing_balance'));
        // The credit period the panel set on the party travels with its statement, so the screen's
        // "Credit Period" line answers from the store instead of this till's copy of the supplier.
        $this->assertSame(45, $res->json('party.credit_period_days'));
    }

    public function test_the_till_names_the_party_by_the_key_it_holds(): void
    {
        $this->city->update(['external_id' => 'cust_city_medicals']);
        $this->bill('INV-A', '2026-11-01', 1000, ['paid_amount' => 1000]);

        $byKey = $this->ledger('cust_city_medicals')->assertOk();
        // The key the till's directory holds reaches the account the register filed under its own id.
        $this->assertSame(
            [
                ['2026-11-01', 'Invoice', 'INV-A', 1000.0, 0.0, 1500.0],
                ['2026-11-01', 'Payment', 'RCPT-INV-A', 0.0, 1000.0, 500.0],
            ],
            $this->shape($byKey->json('rows'))
        );
        $this->assertSame(500.0, (float) $byKey->json('opening_balance'));
        $this->assertSame($this->city->id, (int) $byKey->json('party.id'));

        // A party with no documents has its opening balance and nothing else.
        $quiet = $this->ledger((string) $this->coastal->id)->assertOk();
        $this->assertSame([], $quiet->json('rows'));
        $this->assertSame(0.0, (float) $quiet->json('closing_balance'));
        // A party the panel never set credit days for is answered as unknown, not as thirty days.
        $this->assertNull($quiet->json('party.credit_period_days'));
    }

    public function test_a_party_this_store_does_not_have_has_no_statement(): void
    {
        $foreign = Party::create([
            'store_id' => $this->storeB->id,
            'type' => 'customer',
            'name' => 'City Medicals',
            'phone' => '9999000099',
            'opening_balance' => 4000,
            'current_balance' => 4000,
            'is_active' => true,
        ]);
        Invoice::create([
            'store_id' => $this->storeB->id,
            'module_key' => 'invoice',
            'invoice_number' => 'INV-B-1',
            'invoice_date' => '2026-11-01',
            'customer_id' => $foreign->id,
            'customer_name' => $foreign->name,
            'grand_total' => 4000,
            'paid_amount' => 0,
            'payment_mode' => 'Credit',
            'status' => 'issued',
        ]);

        // The token's store scopes the party before its ledger is read, so another branch's account is
        // nobody's document here.
        $this->ledger((string) $foreign->id)->assertNotFound();
        $this->ledger('cust_nobody')->assertNotFound();

        // And a bill filed against this store's party from another store's ledger does not appear.
        Invoice::create([
            'store_id' => $this->storeB->id,
            'module_key' => 'invoice',
            'invoice_number' => 'INV-LEAK',
            'invoice_date' => '2026-11-04',
            'customer_id' => $this->city->id,
            'customer_name' => $this->city->name,
            'grand_total' => 9000,
            'paid_amount' => 0,
            'payment_mode' => 'Credit',
            'status' => 'issued',
        ]);
        $mine = $this->ledger((string) $this->city->id)->assertOk();
        $this->assertSame([], array_values(array_filter($mine->json('rows'), fn ($r) => $r['doc_number'] === 'INV-LEAK')));
        $this->assertSame(500.0, (float) $mine->json('closing_balance'));
    }

    public function test_an_older_on_account_note_is_not_shown_as_money_refunded(): void
    {
        // Earlier releases filed these with paid_amount equal to the total.
        foreach (['Credit Adjust' => 'SRN-OLD-1', 'Store Credit' => 'SRN-OLD-2'] as $mode => $number) {
            $this->bill($number, now()->toDateString(), 100, [
                'module_key' => 'credit_note', 'paid_amount' => 100, 'payment_mode' => $mode,
            ]);
        }

        $rows = $this->ledger((string) $this->city->id)->assertOk()->json('rows');

        $this->assertSame([], array_values(array_filter($rows, fn ($r) => $r['type'] === 'REFUND')));
        $this->assertEquals(300.0, (float) end($rows)['running_balance']);
    }
}
