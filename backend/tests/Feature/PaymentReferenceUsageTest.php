<?php

namespace Tests\Feature;

use App\Models\Invoice;
use App\Models\InvoicePayment;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T3.2: the till asks the server whether a cheque, UTR or bank reference has
 * already been taken in, instead of checking the bills that happen to sit on this
 * machine. A reference is a store's fact, not a counter's.
 */
class PaymentReferenceUsageTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Store $other;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Reference Store',
            'code' => 'REF-01',
            'is_active' => true,
        ]);
        $this->other = Store::create([
            'name' => 'Other Reference Store',
            'code' => 'REF-02',
            'is_active' => true,
        ]);
    }

    private function payment(array $overrides = []): InvoicePayment
    {
        $storeId = $overrides['store_id'] ?? $this->store->id;

        $invoice = Invoice::create(array_merge([
            'store_id' => $storeId,
            'module_key' => 'invoice',
            'invoice_number' => 'INV/2627/00000' . random_int(1000, 9999),
            'invoice_date' => now()->toDateString(),
            'grand_total' => 500.00,
            'paid_amount' => 500.00,
            'payment_mode' => 'Cheque',
            'payment_status' => 'paid',
            'status' => 'issued',
        ], $overrides['invoice'] ?? []));
        unset($overrides['invoice'], $overrides['store_id']);

        return InvoicePayment::create(array_merge([
            'store_id' => $storeId,
            'invoice_id' => $invoice->id,
            'payment_mode' => 'Cheque',
            'amount' => 500.00,
            'reference_no' => 'CHQ-90091',
            'status' => 'received',
        ], $overrides));
    }

    private function usage(string $reference, int $storeId)
    {
        return $this->getJson('/api/payments/reference-usage?reference=' . urlencode($reference), [
            'X-Store-Id' => (string) $storeId,
        ]);
    }

    public function test_a_reference_the_store_took_in_answers_used(): void
    {
        $this->payment(['reference_no' => 'CHQ-90091', 'counter_code' => 'C01']);

        $response = $this->usage('CHQ-90091', $this->store->id);

        $response->assertStatus(200)
            ->assertJsonPath('success', true)
            ->assertJsonPath('used', true);

        $lines = $response->json('used_by');
        $this->assertCount(1, $lines);
        $this->assertSame('CHQ-90091', $lines[0]['reference_no']);
        $this->assertSame('received', $lines[0]['status']);
        $this->assertNotSame('', $lines[0]['invoice_number']);
    }

    public function test_a_refunded_payment_frees_its_reference(): void
    {
        $this->payment(['reference_no' => 'UTR-77001', 'status' => 'refunded']);

        $this->usage('UTR-77001', $this->store->id)
            ->assertStatus(200)
            ->assertJsonPath('used', false)
            ->assertJsonCount(0, 'used_by');
    }

    public function test_another_stores_reference_is_not_this_stores(): void
    {
        $this->payment(['store_id' => $this->other->id, 'reference_no' => 'UTR-55001']);

        $this->usage('UTR-55001', $this->store->id)
            ->assertStatus(200)
            ->assertJsonPath('used', false);

        $this->usage('UTR-55001', $this->other->id)
            ->assertStatus(200)
            ->assertJsonPath('used', true);
    }

    public function test_a_reference_is_matched_exactly_not_by_fragment(): void
    {
        $this->payment(['reference_no' => 'UTR-5500123']);

        $this->usage('UTR-55001', $this->store->id)
            ->assertStatus(200)
            ->assertJsonPath('used', false);
    }

    public function test_an_empty_reference_is_not_a_question(): void
    {
        $this->usage('', $this->store->id)
            ->assertStatus(422)
            ->assertJsonPath('errors.reference', ['The reference field is required.']);
    }
}
