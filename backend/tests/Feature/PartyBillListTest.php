<?php

namespace Tests\Feature;

use App\Models\Invoice;
use App\Models\InvoiceItem;
use App\Models\Party;
use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * The debit note screen allocates a party's complaint against the bills that party actually took
 * delivery of, and the party ledger lists the same documents. Both used to read the till's own
 * copies of `invoices` and `invoice_items`, so a bill sold at another counter was invisible. The
 * store already keeps the party on the row, so the ask is one filter.
 */
class PartyBillListTest extends TestCase
{
    use RefreshDatabase;

    private Store $storeA;
    private Store $storeB;
    private Party $city;
    private Party $coastal;
    private Product $product;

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
            'opening_balance' => 0,
            'current_balance' => 0,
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

        $this->product = Product::create([
            'store_id' => $this->storeA->id,
            'name' => 'Paracetamol 500',
            'current_stock' => 100,
            'mrp' => 118.00,
            'sel_rate' => 100.00,
            'gst_percent' => 18.00,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);
    }

    private function till(): static
    {
        return $this->withHeaders(['X-Store-Id' => (string) $this->storeA->id]);
    }

    private function bill(Store $store, string $number, Party|int|null $customer, array $over = []): Invoice
    {
        $customerId = $customer instanceof Party ? $customer->id : $customer;
        $name = $customer instanceof Party ? $customer->name : 'Walk-in Customer';

        return Invoice::create(array_merge([
            'store_id' => $store->id,
            'module_key' => 'invoice',
            'invoice_number' => $number,
            'invoice_date' => now()->subDays(2)->toDateString(),
            'customer_id' => $customerId,
            'customer_name' => $name,
            'subtotal' => 200,
            'tax_total' => 36,
            'grand_total' => 236,
            'paid_amount' => 236,
            'payment_mode' => 'Cash',
            'status' => 'issued',
        ], $over));
    }

    private function numbers(array $rows): array
    {
        return collect($rows)->pluck('invoice_number')->all();
    }

    public function test_the_party_filter_answers_only_that_account_and_carries_its_lines(): void
    {
        $this->bill($this->storeA, 'INV-CITY-1', $this->city);
        $second = $this->bill($this->storeA, 'INV-CITY-2', $this->city, [
            'invoice_date' => now()->subDays(9)->toDateString(),
        ]);
        InvoiceItem::create([
            'invoice_id' => $second->id,
            'product_id' => $this->product->id,
            'product_name' => 'Paracetamol 500',
            'batch_no' => 'PAR-01',
            'qty' => 2,
            'units_per_pack' => 1,
            'unit_price' => 100.00,
            'taxable_amount' => 200.00,
            'gst_percent' => 18,
            'tax_amount' => 36.00,
            'total_amount' => 236.00,
        ]);
        $this->bill($this->storeA, 'INV-COASTAL-1', $this->coastal);
        $this->bill($this->storeA, 'INV-WALKIN-1', null);

        $rows = $this->till()->getJson('/api/invoices?customer_id=' . $this->city->id)
            ->assertOk()
            ->json('data');

        $this->assertEqualsCanonicalizing(['INV-CITY-1', 'INV-CITY-2'], $this->numbers($rows));
        // The allocation screen prices each line off the bill it was sold on, so the list has to
        // carry the lines rather than make the till read every bill again.
        $withLines = collect($rows)->firstWhere('invoice_number', 'INV-CITY-2');
        $this->assertSame(236.0, (float) $withLines['grand_total']);
        $line = $withLines['items'][0] ?? [];
        $this->assertNotSame([], $line);
        $this->assertSame('Paracetamol 500', $line['product_name']);
        $this->assertSame(2.0, (float) $line['qty']);
        $this->assertSame(100.0, (float) $line['unit_price']);

        // The party's own notes come out of the same door, which is how much was already given back
        // is counted without a book of returns on the till.
        $this->bill($this->storeA, 'SR/CITY-1', $this->city, [
            'module_key' => 'credit_note',
            'grand_total' => -118,
            'original_invoice_number' => 'INV-CITY-1',
        ]);

        $notes = $this->till()->getJson('/api/invoices?customer_id=' . $this->city->id . '&module=credit_notes')
            ->assertOk();
        $this->assertSame(['SR/CITY-1'], $this->numbers($notes->json('data')));

        $bills = $this->till()->getJson('/api/invoices?customer_id=' . $this->city->id . '&module=invoices')
            ->assertOk();
        $this->assertEqualsCanonicalizing(['INV-CITY-1', 'INV-CITY-2'], $this->numbers($bills->json('data')));
    }

    public function test_a_party_of_another_store_buys_nothing_here(): void
    {
        $this->bill($this->storeA, 'INV-CITY-1', $this->city);
        $foreign = $this->bill($this->storeB, 'INV-STB-1', $this->city->id, ['customer_name' => 'City Medicals']);

        // The token's store scopes the list before the filter runs, so a query string naming another
        // store's bill id cannot reach it — and its party id matches nothing here.
        $rows = $this->till()->getJson('/api/invoices?customer_id=' . $foreign->customer_id . '&search=INV-STB-1')
            ->assertOk();
        $this->assertSame([], $rows->json('data'));

        $mine = $this->till()->getJson('/api/invoices?customer_id=' . $this->city->id)->assertOk();
        $this->assertSame(['INV-CITY-1'], $this->numbers($mine->json('data')));
    }

    public function test_the_till_names_its_party_by_the_key_it_holds(): void
    {
        $this->city->update(['external_id' => 'cust_city_medicals']);
        $this->bill($this->storeA, 'INV-CITY-1', $this->city);
        $this->bill($this->storeA, 'INV-COASTAL-1', $this->coastal);

        // The debit note screen and the party ledger ask with the customer row the till holds, whose
        // id is the store's external key. It has to reach the bills the register filed for her.
        $rows = $this->till()->getJson('/api/invoices?customer_id=cust_city_medicals')
            ->assertOk()
            ->json('data');
        $this->assertSame(['INV-CITY-1'], $this->numbers($rows));

        // A key no party of this store carries narrows the list to nothing; it must not read as 0
        // against a column holding 0 and fall through to the whole register.
        $none = $this->till()->getJson('/api/invoices?customer_id=cust_nobody')
            ->assertOk()
            ->json('data');
        $this->assertSame([], $none);
    }
}
