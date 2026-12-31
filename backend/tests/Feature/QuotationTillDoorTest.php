<?php

namespace Tests\Feature;

use App\Models\Invoice;
use App\Models\Party;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T2.5 — the counter's quotation door: the server numbers the quote, a lost
 * answer resolves to the same row, and converting the quote never bills it.
 */
class QuotationTillDoorTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Party $customer;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Till Quotation Store',
            'code' => 'QTILL',
            'state_code' => '32',
            'gst_type' => 'regular',
            'tax_mode' => 'exclusive',
            'is_active' => true,
        ]);

        $this->customer = Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'Till Quotation Customer',
            'opening_balance' => 0,
            'current_balance' => 0,
            'is_active' => true,
        ]);
    }

    private function payload(array $overrides = []): array
    {
        return array_merge([
            'external_id' => 'quot_till_1',
            'customer_id' => $this->customer->id,
            'customer_name' => 'Till Quotation Customer',
            'invoice_date' => now()->toDateString(),
            'items' => [[
                'product_name' => 'Estimate Widget',
                'batch_no' => 'EW-01',
                'qty' => 2,
                'unit_price' => 100,
                'gst_percent' => 18,
            ]],
        ], $overrides);
    }

    private function till()
    {
        return $this->withHeaders(['X-Store-Id' => (string) $this->store->id]);
    }

    public function test_an_issued_quotation_draws_the_server_number_and_is_listed_in_the_write_ledger(): void
    {
        $this->autoIdempotencyKey = false;

        $response = $this->till()
            ->withHeader('X-Idempotency-Key', 'quote-door-1')
            ->postJson('/api/quotations', $this->payload())
            ->assertCreated();

        $quotation = $response->json('quotation');
        $this->assertMatchesRegularExpression('#^QUO/\d{4}/000001$#', $quotation['invoice_number']);
        $this->assertSame('quotation', $quotation['module_key']);
        $this->assertSame(236, (int) round((float) $quotation['grand_total']));
        // The store and the buyer are in the same state, so the ₹36 tax splits CGST/SGST.
        $this->assertSame(18.0, (float) $quotation['cgst_total']);
        $this->assertSame(0.0, (float) $quotation['igst_total']);
        $this->assertCount(1, $quotation['items']);
        $this->assertSame('EW-01', $quotation['items'][0]['batch_no']);

        $this->till()->getJson('/api/writes/quote-door-1')
            ->assertOk()
            ->assertJsonPath('status', 'saved')
            ->assertJsonPath('document.table', 'invoices')
            ->assertJsonPath('document.id', (int) $quotation['id'])
            ->assertJsonPath('document.number', $quotation['invoice_number']);
    }

    public function test_an_inclusive_till_rate_is_not_taxed_twice_and_loose_units_count(): void
    {
        $quotation = $this->till()->postJson('/api/quotations', $this->payload([
            'tax_mode' => 'inclusive',
            'items' => [[
                'product_name' => 'Estimate Widget',
                'qty' => 1,
                'loose_qty' => 5,
                'units_per_pack' => 10,
                'unit_price' => 118,
                'gst_percent' => 18,
            ]],
        ]))->assertCreated()->json('quotation');

        $this->assertSame(177.0, (float) $quotation['grand_total']);
        $this->assertSame(27.0, (float) $quotation['tax_total']);
        $this->assertSame(150.0, (float) $quotation['subtotal']);
    }

    public function test_a_draft_takes_no_number_and_issuing_it_draws_the_series(): void
    {
        $draft = $this->till()->postJson('/api/quotations', $this->payload([
            'status' => 'draft',
        ]))->assertCreated();

        $this->assertStringStartsWith('DRAFT-', (string) $draft->json('quotation.invoice_number'));
        $this->assertSame(0, DB::table('document_numbers')->where('store_id', $this->store->id)->count());

        $issued = $this->till()->putJson('/api/quotations/' . $draft->json('quotation.id'), $this->payload([
            'status' => 'issued',
        ]))->assertOk();

        $this->assertMatchesRegularExpression('#^QUO/\d{4}/000001$#', (string) $issued->json('quotation.invoice_number'));
    }

    public function test_converting_marks_the_quote_without_creating_a_second_document(): void
    {
        $created = $this->till()->postJson('/api/quotations', $this->payload())->assertCreated();
        $id = (int) $created->json('quotation.id');

        $converted = $this->till()->postJson('/api/quotations/' . $id . '/convert')->assertOk();
        $this->assertSame('converted', $converted->json('quotation.status'));

        $this->assertSame(1, Invoice::where('store_id', $this->store->id)->count());
        $this->assertSame('converted', Invoice::find($id)->status);

        // A converted quotation is closed to edits.
        $this->till()->putJson('/api/quotations/' . $id, $this->payload())->assertStatus(422);
    }

    public function test_a_retry_under_the_same_external_id_returns_the_same_quotation(): void
    {
        $first = $this->till()->postJson('/api/quotations', $this->payload())->assertCreated();

        $second = $this->till()->postJson('/api/quotations', $this->payload())->assertOk();

        $this->assertTrue((bool) $second->json('is_idempotent_replay'));
        $this->assertSame((int) $first->json('quotation.id'), (int) $second->json('quotation.id'));
        $this->assertSame($first->json('quotation.invoice_number'), $second->json('quotation.invoice_number'));
        $this->assertSame(1, Invoice::where('store_id', $this->store->id)->count());
    }

    public function test_another_stores_quotation_is_invisible(): void
    {
        $created = $this->till()->postJson('/api/quotations', $this->payload())->assertCreated();
        $id = (int) $created->json('quotation.id');

        $other = Store::create([
            'name' => 'Other Quotation Store',
            'code' => 'QOTHER',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->withHeaders(['X-Store-Id' => (string) $other->id])
            ->postJson('/api/quotations/' . $id . '/convert')
            ->assertNotFound();
    }
    public function test_the_place_of_supply_follows_the_party_and_store_not_the_tills_claim(): void
    {
        $karnataka = Store::create([
            'name' => 'Karnataka Quotation Store',
            'code' => 'QKA',
            'state_code' => '29',
            'is_active' => true,
        ]);

        $party = Party::create([
            'store_id' => $karnataka->id,
            'type' => 'customer',
            'name' => 'Karnataka Buyer',
            'gstin' => '29AAACQ1234F1Z1',
            'opening_balance' => 0,
            'current_balance' => 0,
            'is_active' => true,
        ]);

        $response = $this->withHeaders(['X-Store-Id' => (string) $karnataka->id])
            ->postJson('/api/quotations', $this->payload([
                'customer_id' => $party->id,
                'place_of_supply' => '32-Kerala',
                'customer_gstin' => null,
            ]))
            ->assertCreated();

        $this->assertSame('29-Karnataka', $response->json('quotation.place_of_supply'));
        $this->assertSame('Karnataka Buyer', $response->json('quotation.customer_name'));
        // In-state, so the ₹36 tax is CGST + SGST rather than ₹36 IGST.
        $this->assertSame(18.0, (float) $response->json('quotation.cgst_total'));
        $this->assertSame(0.0, (float) $response->json('quotation.igst_total'));
    }
}
