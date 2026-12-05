<?php

namespace Tests\Feature;

use App\Models\Counter;
use App\Models\Invoice;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * T3.3 (ONL-002): the bill's edit trail is the store's, not the till's notebook.
 *
 * The till used to keep `edit_history` on its own cached row, so the trail of who
 * revised a bill, when, and what it was worth before and after existed only on the
 * machine that happened to press the key. A re-imaged till, or a second counter, had
 * no trail at all. The revision and the void are already the server's, so the server
 * records the trail with them and answers with it when the bill is read.
 */
class InvoiceEditTrailTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Store $other;
    private Counter $counter;
    private Counter $otherCounter;
    private User $manager;
    private Product $product;
    private Product $otherProduct;
    private ProductBatch $batch;
    private ProductBatch $otherBatch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Trail Store',
            'code' => 'TRL1',
            'gst_type' => 'regular',
            'tax_mode' => 'exclusive',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->other = Store::create([
            'name' => 'Other Trail Store',
            'code' => 'TRL2',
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
            'device_uuid' => 'uuid_trl_c01',
            'unlock_pin_hash' => Hash::make('1234'),
        ]);

        $this->otherCounter = Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C02',
            'counter_name' => 'Counter 02',
            'status' => 'active',
            'device_uuid' => 'uuid_trl_c02',
            'unlock_pin_hash' => Hash::make('1234'),
        ]);

        $this->product = $this->makeProduct($this->store, 'Trail Syrup 100ml', 'prod_trl_1');
        $this->otherProduct = $this->makeProduct($this->store, 'Trail Strip 10s', 'prod_trl_2');
        $this->batch = $this->makeBatch($this->store, $this->product, 'BCH-TRL-1');
        $this->otherBatch = $this->makeBatch($this->store, $this->otherProduct, 'BCH-TRL-2');

        // G12: a void needs an approver's grant before the counter may file it.
        $this->manager = User::create([
            'name' => 'Trail Manager',
            'email' => 'manager@trl.in',
            'username' => 'trlmanager',
            'password' => bcrypt('trail-manager-pass'),
            'role' => 'manager',
            'store_id' => $this->store->id,
        ]);
    }

    private function makeProduct(Store $store, string $name, string $externalId): Product
    {
        return Product::create([
            'store_id' => $store->id,
            'name' => $name,
            'external_id' => $externalId,
            'hsn_code' => '3004',
            'current_stock' => 40,
            'mrp' => 150.00,
            'sel_rate' => 100.00,
            'gst_percent' => 12.00,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);
    }

    private function makeBatch(Store $store, Product $product, string $batchNo): ProductBatch
    {
        return ProductBatch::create([
            'store_id' => $store->id,
            'product_id' => $product->id,
            'batch_no' => $batchNo,
            'expiry_date' => '2028-01-01',
            'stock_qty' => 40,
            'mrp' => 150.00,
            'selling_rate' => 100.00,
        ]);
    }

    private function line(Product $product, ProductBatch $batch, float $qty = 2.0): array
    {
        return [
            'product_id' => $product->id,
            'product_name' => $product->name,
            'batch_id' => $batch->id,
            'batch_no' => $batch->batch_no,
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
    private function fileBill(array $lines, string $externalId = 'trl_till_1', string $counterCode = 'C01'): Invoice
    {
        $totals = array_sum(array_column($lines, 'total_amount'));
        $tax = array_sum(array_column($lines, 'tax_amount'));

        $response = $this->withHeaders([
            'X-Store-Id' => (string) $this->store->id,
            'X-Device-UUID' => 'uuid_trl_c01',
        ])->postJson('/api/invoices', [
            'external_id' => $externalId,
            'counter_code' => $counterCode,
            'customer_name' => 'Trail Customer',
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

    private function revise(Invoice $invoice, array $lines, string $reason, string $key): \Illuminate\Testing\TestResponse
    {
        $totals = array_sum(array_column($lines, 'total_amount'));
        $tax = array_sum(array_column($lines, 'tax_amount'));

        return $this->withHeaders([
            'X-Store-Id' => (string) $this->store->id,
            'X-Device-UUID' => 'uuid_trl_c01',
        ])->putJson("/api/invoices/{$invoice->id}", [
            'payment_mode' => 'Cash',
            'grand_total' => $totals,
            'taxable_subtotal' => round($totals - $tax, 2),
            'tax_total' => $tax,
            'paid_amount' => $totals,
            'items' => $lines,
            'reason' => $reason,
            'operator' => 'Cashier Anvar',
        ], ['X-Idempotency-Key' => $key]);
    }

    public function test_a_bill_no_one_touched_has_no_trail(): void
    {
        $invoice = $this->fileBill([$this->line($this->product, $this->batch, 2)]);

        $response = $this->withHeaders([
            'X-Store-Id' => (string) $this->store->id,
            'X-Device-UUID' => 'uuid_trl_c01',
        ])->getJson("/api/invoices/{$invoice->id}");

        $response->assertStatus(200)->assertJsonPath('history', []);
    }

    public function test_a_revision_is_filed_in_the_trail_with_the_store_figures(): void
    {
        $invoice = $this->fileBill([$this->line($this->product, $this->batch, 2)]);

        $this->revise($invoice, [$this->line($this->product, $this->batch, 1)], 'Wrong quantity billed', 'trl_rev_1')
            ->assertStatus(200);

        $history = $this->withHeaders([
            'X-Store-Id' => (string) $this->store->id,
            'X-Device-UUID' => 'uuid_trl_c01',
        ])->getJson("/api/invoices/{$invoice->id}")->json('history');

        $this->assertCount(1, $history);
        $this->assertSame('revised', $history[0]['action']);
        $this->assertSame('Wrong quantity billed', $history[0]['reason']);
        // The money is what the server filed, not what the till was previewing. PHP
        // writes an integral float into JSON without the fraction, so the till reads
        // these as numbers rather than depending on the JSON type.
        $this->assertSame(224.0, (float) $history[0]['old_total']);
        $this->assertSame(112.0, (float) $history[0]['new_total']);
        $this->assertSame('C01', $history[0]['counter_code']);
        // The person at the keyboard owns the edit, not whoever signed the token on.
        $this->assertSame('Cashier Anvar', $history[0]['actor']);
        $this->assertNotEmpty($history[0]['at']);
    }

    public function test_a_cancellation_lands_in_the_same_trail_in_order(): void
    {
        $invoice = $this->fileBill([$this->line($this->product, $this->batch, 2)]);
        $this->revise($invoice, [$this->line($this->product, $this->batch, 1)], 'Wrong quantity billed', 'trl_rev_2')
            ->assertStatus(200);

        $this->otherCounter->refresh();
        $token = $this->grantCancellationToken($invoice, [
            'action' => 'cancel',
            'mode' => 'manager',
            'identifier' => 'trlmanager',
            'secret' => 'trail-manager-pass',
            'requested_by' => 'Counter 02',
            'counter_code' => 'C02',
        ]);

        // Tests\Support\FakeCounterGuard stands for the counter a request names, so
        // this void arrives as C02 — the workstation that pressed it, not the one that sold.
        $this->withHeaders([
            'X-Store-Id' => (string) $this->store->id,
            'X-Device-UUID' => 'uuid_trl_c02',
        ])->postJson("/api/invoices/{$invoice->id}/cancel", [
            'reason' => 'Customer took the medicine back',
            'counter_code' => 'C02',
            'operator' => 'Cashier Fadeel',
            'approval_token' => $token,
        ], ['X-Idempotency-Key' => 'trl_cnl_1'])->assertStatus(200);

        $history = $this->withHeaders([
            'X-Store-Id' => (string) $this->store->id,
            'X-Device-UUID' => 'uuid_trl_c01',
        ])->getJson("/api/invoices/{$invoice->id}")->json('history');

        $this->assertSame(['revised', 'cancelled'], array_column($history, 'action'));
        $this->assertSame('Customer took the medicine back', $history[1]['reason']);
        $this->assertSame('C02', $history[1]['counter_code']);
        // The void's trail names the cashier who pressed it, next to the approver's grant.
        $this->assertSame('Cashier Fadeel', $history[1]['actor']);
    }

    public function test_a_replayed_revision_files_one_trail_entry(): void
    {
        $invoice = $this->fileBill([$this->line($this->product, $this->batch, 2)]);
        $lines = [$this->line($this->product, $this->batch, 1)];

        $this->revise($invoice, $lines, 'Wrong quantity billed', 'trl_rev_3')->assertStatus(200);
        $replay = $this->revise($invoice, $lines, 'Wrong quantity billed', 'trl_rev_3');
        $replay->assertStatus(200);

        $history = $this->withHeaders([
            'X-Store-Id' => (string) $this->store->id,
            'X-Device-UUID' => 'uuid_trl_c01',
        ])->getJson("/api/invoices/{$invoice->id}")->json('history');

        $this->assertCount(1, $history);
    }

    public function test_the_trail_names_the_bill_it_belongs_to_and_not_the_next_one(): void
    {
        $first = $this->fileBill([$this->line($this->product, $this->batch, 2)], 'trl_till_a');
        $second = $this->fileBill([$this->line($this->otherProduct, $this->otherBatch, 3)], 'trl_till_b');

        $this->revise($first, [$this->line($this->product, $this->batch, 1)], 'Only the first bill', 'trl_rev_4')
            ->assertStatus(200);

        $headers = [
            'X-Store-Id' => (string) $this->store->id,
            'X-Device-UUID' => 'uuid_trl_c01',
        ];
        $this->assertCount(1, $this->withHeaders($headers)->getJson("/api/invoices/{$first->id}")->json('history'));
        $this->assertSame([], $this->withHeaders($headers)->getJson("/api/invoices/{$second->id}")->json('history'));
    }

    public function test_another_store_reading_the_same_number_gets_no_trail_of_this_bill(): void
    {
        $invoice = $this->fileBill([$this->line($this->product, $this->batch, 2)], 'trl_till_cross');
        $this->revise($invoice, [$this->line($this->product, $this->batch, 1)], 'Mine only', 'trl_rev_5')
            ->assertStatus(200);

        $theirs = Invoice::create([
            'store_id' => $this->other->id,
            'counter_id' => null,
            'module_key' => 'invoice',
            'invoice_number' => $invoice->invoice_number,
            'invoice_date' => now()->toDateString(),
            'customer_name' => 'Other Store Customer',
            'subtotal' => 100.00,
            'taxable_subtotal' => 100.00,
            'tax_total' => 12.00,
            'grand_total' => 112.00,
            'paid_amount' => 112.00,
            'payment_mode' => 'Cash',
            'status' => 'issued',
            'counter_code' => 'C01',
        ]);

        $response = $this->withHeaders([
            'X-Store-Id' => (string) $this->other->id,
            'X-Device-UUID' => 'uuid_trl_c01',
        ])->getJson("/api/invoices/{$theirs->id}");

        $response->assertStatus(200)->assertJsonPath('history', []);
    }
}
