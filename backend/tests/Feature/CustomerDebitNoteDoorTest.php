<?php

namespace Tests\Feature;

use App\Models\CompanySetting;
use App\Models\CustomerDebitNote;
use App\Models\Invoice;
use App\Models\Party;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * ONL-001 — the counter's customer debit note register: the server files the
 * note, recomputes both sides of every line, refuses a made-up invoice and a
 * duplicate number, and appends its own audit entry on each edit.
 */
class CustomerDebitNoteDoorTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Party $customer;
    private Invoice $invoice;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Debit Note Store',
            'code' => 'DN01',
            'state_code' => '32',
            'gst_type' => 'regular',
            'is_active' => true,
        ]);

        $this->customer = Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'City Medicals',
            'gstin' => '32AAACB2212Q1ZX',
            'opening_balance' => 0,
            'current_balance' => 0,
            'is_active' => true,
        ]);

        $this->invoice = Invoice::create([
            'store_id' => $this->store->id,
            'module_key' => 'invoice',
            'invoice_number' => 'INV/2026-27/0001',
            'invoice_date' => now()->subDays(3)->toDateString(),
            'customer_id' => $this->customer->id,
            'customer_name' => 'City Medicals',
            'subtotal' => 100,
            'tax_total' => 18,
            'grand_total' => 118,
            'paid_amount' => 118,
            'payment_mode' => 'Cash',
            'status' => 'issued',
        ]);

        // The payload below prices GST on top of the rate.
        $this->priceWithTax('exclusive');
    }

    private function priceWithTax(string $mode): void
    {
        CompanySetting::updateOrCreate(
            ['store_id' => $this->store->id, 'key' => 'billing'],
            ['value' => ['tax_mode' => $mode]]
        );
    }

    private function till()
    {
        return $this->withHeaders(['X-Store-Id' => (string) $this->store->id]);
    }

    private function payload(array $overrides = []): array
    {
        return array_merge([
            'external_id' => 'cdn_till_1',
            'debit_note_number' => 'DN-9001',
            'debit_note_date' => now()->toDateString(),
            'received_date' => now()->toDateString(),
            'customer_id' => $this->customer->id,
            'customer_dn_amount' => 118,
            'credit_note_option' => 'B',
            'lines' => [[
                'product_id' => 'p1',
                'product_name' => 'Paracetamol 500',
                'customer_qty' => 2,
                'customer_unit_price' => 50,
                'customer_gst_percent' => 18,
                'allocations' => [[
                    'invoice_number' => 'INV/2026-27/0001',
                    'invoice_id' => $this->invoice->id,
                    'product_id' => 'p1',
                    'product_name' => 'Paracetamol 500',
                    'batch_no' => 'PAR-01',
                    'return_qty' => 2,
                    'sold_qty' => 10,
                    'unit_price' => 50,
                    'total_amount' => 118,
                    'taxable_amount' => 100,
                    'condition' => 'restock',
                    'reason' => 'customer_return',
                ]],
                'line_status' => 'pending',
            ]],
        ], $overrides);
    }

    public function test_registering_a_note_computes_both_sides_and_files_a_received_row(): void
    {
        $this->autoIdempotencyKey = false;

        $response = $this->till()
            ->withHeader('X-Idempotency-Key', 'dn-door-1')
            ->postJson('/api/customer-debit-notes', $this->payload())
            ->assertCreated();

        $note = $response->json('debit_note');
        $this->assertSame('DN-9001', $note['debit_note_number']);
        $this->assertSame('received', $note['status']);
        $this->assertSame(118.0, (float) $note['customer_dn_amount']);
        // our side is the sum of the allocation totals (118).
        $this->assertSame(118.0, (float) $note['our_calculated_amount']);
        $this->assertSame(0.0, (float) $note['variance']);
        $this->assertSame('full', $note['lines'][0]['allocation_status']);
        // customer side is qty*price + gst = 100 + 18.
        $this->assertSame(118.0, (float) $note['lines'][0]['customer_line_total']);
        $this->assertSame('DEBIT_NOTE_RECEIVED', $note['audit_log'][0]['action']);

        $this->assertSame(1, CustomerDebitNote::where('store_id', $this->store->id)->count());

        $this->till()->getJson('/api/writes/dn-door-1')
            ->assertOk()
            ->assertJsonPath('status', 'saved')
            ->assertJsonPath('document.table', 'customer_debit_notes')
            ->assertJsonPath('document.id', (int) $note['id']);
    }

    public function test_loose_tablets_and_the_bill_line_details_survive_registration(): void
    {
        $payload = $this->payload();
        $line = &$payload['lines'][0];
        // Two strips of 15 and 5 loose tablets at 30 a strip, 12% included.
        $this->priceWithTax('inclusive');
        $line['customer_qty'] = 2;
        $line['customer_loose_qty'] = 5;
        $line['units_per_pack'] = 15;
        $line['customer_unit_price'] = 30;
        $line['customer_gst_percent'] = 12;
        $line['allocations'][0] = array_merge($line['allocations'][0], [
            'return_qty' => 2,
            'return_loose_qty' => 5,
            'units_per_pack' => 15,
            'sold_qty' => 2,
            'sold_loose_qty' => 5,
            'unit_price' => 30,
            'total_amount' => 70,
        ]);

        $note = $this->till()->postJson('/api/customer-debit-notes', $payload)
            ->assertCreated()
            ->json('debit_note');

        $filed = $note['lines'][0];
        $this->assertSame('full', $filed['allocation_status']);
        $this->assertSame(70.0, (float) $filed['customer_line_total']);
        $this->assertSame(5.0, (float) $filed['customer_loose_qty']);
        $alloc = $filed['allocations'][0];
        $this->assertSame(15, (int) ($alloc['units_per_pack'] ?? 0));
        $this->assertSame(5.0, (float) $alloc['return_loose_qty']);
        $this->assertSame('p1', $alloc['product_id'] ?? null);
        $this->assertSame('PAR-01', $alloc['batch_no'] ?? null);
    }

    public function test_a_line_of_loose_tablets_alone_can_be_registered(): void
    {
        $payload = $this->payload();
        $payload['lines'][0]['customer_qty'] = 0;
        $payload['lines'][0]['customer_loose_qty'] = 5;
        $payload['lines'][0]['units_per_pack'] = 15;
        $payload['lines'][0]['allocations'][0]['return_qty'] = 0;
        $payload['lines'][0]['allocations'][0]['return_loose_qty'] = 5;
        $payload['lines'][0]['allocations'][0]['units_per_pack'] = 15;

        $this->till()->postJson('/api/customer-debit-notes', $payload)
            ->assertCreated()
            ->assertJsonPath('debit_note.lines.0.allocation_status', 'full');
    }

    public function test_one_note_answers_by_itself_so_the_till_need_not_page_the_register(): void
    {
        $this->autoIdempotencyKey = false;

        $id = $this->till()
            ->withHeader('X-Idempotency-Key', 'dn-door-read-1')
            ->postJson('/api/customer-debit-notes', $this->payload())
            ->assertCreated()
            ->json('debit_note.id');

        // Editing, approving, issuing and settling each start from one note. Reading the whole
        // register and picking it out capped at the store's 500 newest, so an old note could not be
        // opened at all.
        $note = $this->till()->getJson("/api/customer-debit-notes/{$id}")
            ->assertOk()
            ->json('debit_note');

        $this->assertSame('DN-9001', $note['debit_note_number']);
        $this->assertSame(118.0, (float) $note['our_calculated_amount']);
        $this->assertSame('full', $note['lines'][0]['allocation_status']);

        // The number the cashier sees is a reference too, the way a bill is found.
        $this->assertSame($id, $this->till()->getJson('/api/customer-debit-notes/DN-9001')
            ->assertOk()
            ->json('debit_note.id'));

        $this->till()->getJson('/api/customer-debit-notes/424242')->assertNotFound();

        // A note belonging to another store is not there, whichever way it is asked for.
        $other = Store::create(['name' => 'Other DNs', 'code' => 'DN02', 'state_code' => '29', 'is_active' => true]);
        $foreign = CustomerDebitNote::create([
            'store_id' => $other->id,
            'customer_id' => $this->customer->id,
            'customer_name' => 'City Medicals',
            'debit_note_number' => 'DN-9002',
            'debit_note_date' => now()->toDateString(),
            'customer_dn_amount' => 100,
            'our_calculated_amount' => 100,
            'variance' => 0,
            'status' => 'received',
            'lines' => [],
            'credit_notes_issued' => [],
            'audit_log' => [],
        ]);

        $this->till()->getJson('/api/customer-debit-notes/' . $foreign->id)->assertNotFound();
    }

    public function test_the_register_narrows_to_the_party_key_the_till_holds(): void
    {
        $this->customer->update(['external_id' => 'cust_city_medicals']);
        $this->till()->postJson('/api/customer-debit-notes', $this->payload())->assertCreated();

        $coastal = Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'Coastal Drugs',
            'external_id' => 'cust_coastal',
            'gstin' => '29AAACC3313Q1ZY',
            'opening_balance' => 0,
            'current_balance' => 0,
            'is_active' => true,
        ]);
        $this->till()->postJson('/api/customer-debit-notes', $this->payload([
            'external_id' => 'cdn_till_2',
            'debit_note_number' => 'DN-9002',
            'customer_id' => $coastal->external_id,
        ]))->assertCreated();

        // The till lists a party's notes with the key its own directory holds, so the filter has to
        // reach the row registered under the store's party id.
        $mine = $this->till()->getJson('/api/customer-debit-notes?customer_id=cust_city_medicals')
            ->assertOk()
            ->json('debit_notes');
        $this->assertSame(['DN-9001'], array_column($mine, 'debit_note_number'));

        // A key this store has no party for is an empty register. Comparing it against the integer
        // column would read as a note filed with no buyer at all.
        $none = $this->till()->getJson('/api/customer-debit-notes?customer_id=cust_nobody')
            ->assertOk()
            ->json('debit_notes');
        $this->assertSame([], $none);
    }

    public function test_a_made_up_invoice_reference_is_refused(): void
    {
        $payload = $this->payload();
        $payload['lines'][0]['allocations'][0]['invoice_number'] = 'INV/9999/NOPE';

        $this->till()
            ->postJson('/api/customer-debit-notes', $payload)
            ->assertStatus(422)
            ->assertJsonPath('errors.lines.0', 'The note names an invoice this store does not have: INV/9999/NOPE.');

        $this->assertSame(0, CustomerDebitNote::count());
    }

    public function test_a_duplicate_number_for_the_same_customer_is_refused(): void
    {
        $this->till()->postJson('/api/customer-debit-notes', $this->payload())->assertCreated();

        $second = $this->till()->postJson('/api/customer-debit-notes', $this->payload([
            'external_id' => 'cdn_till_2',
        ]));
        $second->assertStatus(422)->assertJsonPath('error', 'DUPLICATE_DEBIT_NOTE');
        $this->assertSame(1, CustomerDebitNote::count());
    }

    public function test_a_retry_under_the_same_external_id_replays_the_note(): void
    {
        $first = $this->till()->postJson('/api/customer-debit-notes', $this->payload())->assertCreated();
        $second = $this->till()->postJson('/api/customer-debit-notes', $this->payload())->assertOk();

        $this->assertTrue((bool) $second->json('is_idempotent_replay'));
        $this->assertSame((int) $first->json('debit_note.id'), (int) $second->json('debit_note.id'));
        $this->assertSame(1, CustomerDebitNote::count());
    }

    public function test_an_edit_recomputes_and_appends_a_server_audit_entry(): void
    {
        $created = $this->till()->postJson('/api/customer-debit-notes', $this->payload())->assertCreated();
        $id = (int) $created->json('debit_note.id');
        $this->assertCount(1, $created->json('debit_note.audit_log'));

        $payload = $this->payload();
        $payload['lines'][0]['line_status'] = 'approved';
        $payload['status'] = 'approved';

        $updated = $this->till()->putJson('/api/customer-debit-notes/' . $id, $payload)->assertOk();
        $this->assertSame('approved', $updated->json('debit_note.status'));
        $this->assertSame('STATUS_APPROVED', $updated->json('debit_note.audit_log.1.action'));
        $this->assertCount(2, $updated->json('debit_note.audit_log'));
    }

    public function test_a_credit_note_issued_note_is_locked_against_edits(): void
    {
        $created = $this->till()->postJson('/api/customer-debit-notes', $this->payload())->assertCreated();
        $id = (int) $created->json('debit_note.id');
        CustomerDebitNote::find($id)->update(['status' => 'credit_note_issued']);

        $this->till()->putJson('/api/customer-debit-notes/' . $id, $this->payload())
            ->assertStatus(422)
            ->assertJsonPath('error', 'DEBIT_NOTE_LOCKED');
    }

    public function test_an_issued_note_still_accepts_its_settlement(): void
    {
        $created = $this->till()->postJson('/api/customer-debit-notes', $this->payload())->assertCreated();
        $id = (int) $created->json('debit_note.id');
        CustomerDebitNote::find($id)->update(['status' => 'credit_note_issued']);

        $settled = $this->till()->putJson('/api/customer-debit-notes/' . $id, $this->payload([
            'status' => 'settled',
            'settlement' => [
                'type' => 'adjust',
                'adjustments' => [['credit_note_id' => 'CN-1', 'amount' => 118, 'method' => 'Against next bill']],
                'refunded_amount' => 0,
                'settled_date' => now()->toDateString(),
            ],
        ]))->assertOk();

        $this->assertSame('settled', $settled->json('debit_note.status'));
        $this->assertSame('adjust', $settled->json('debit_note.settlement.type'));
        $this->assertSame('DEBIT_NOTE_SETTLED', $settled->json('debit_note.audit_log.1.action'));

        // A settled note is closed, including against another settlement.
        $this->till()->putJson('/api/customer-debit-notes/' . $id, $this->payload([
            'status' => 'settled',
        ]))->assertStatus(422)->assertJsonPath('error', 'DEBIT_NOTE_LOCKED');
    }

    public function test_a_karnataka_store_files_the_full_state_label(): void
    {
        $karnataka = Store::create([
            'name' => 'Karnataka Debit Note Store',
            'code' => 'DNKA',
            'state_code' => '29',
            'is_active' => true,
        ]);

        $party = Party::create([
            'store_id' => $karnataka->id,
            'type' => 'customer',
            'name' => 'Bengaluru Medicals',
            'gstin' => '29AAACB2212Q1ZX',
            'opening_balance' => 0,
            'current_balance' => 0,
            'is_active' => true,
        ]);

        Invoice::create([
            'store_id' => $karnataka->id,
            'module_key' => 'invoice',
            'invoice_number' => 'INV/2026-27/0009',
            'invoice_date' => now()->subDays(2)->toDateString(),
            'customer_id' => $party->id,
            'customer_name' => 'Bengaluru Medicals',
            'subtotal' => 100,
            'tax_total' => 18,
            'grand_total' => 118,
            'paid_amount' => 118,
            'payment_mode' => 'Cash',
            'status' => 'issued',
        ]);

        // A state label is longer than a code, and the server's own answer must fit
        // the column it writes it to.
        CompanySetting::create([
            'store_id' => $karnataka->id,
            'key' => 'billing',
            'value' => ['tax_mode' => 'exclusive'],
        ]);

        $response = $this->withHeaders(['X-Store-Id' => (string) $karnataka->id])
            ->postJson('/api/customer-debit-notes', $this->payload([
                'external_id' => 'cdn_till_ka',
                'debit_note_number' => 'DN-9002',
                'customer_id' => $party->id,
                // The till's own idea of the buyer and of the state she is in.
                'customer_name' => 'Some Other Buyer',
                'customer_gstin' => '11AAAAA0000A1Z5',
                'place_of_supply' => '32-Kerala',
                'lines' => [[
                    'product_name' => 'Paracetamol 500',
                    'customer_qty' => 2,
                    'customer_unit_price' => 50,
                    'customer_gst_percent' => 18,
                    'allocations' => [[
                        'invoice_number' => 'INV/2026-27/0009',
                        'return_qty' => 2,
                        'sold_qty' => 10,
                        'unit_price' => 50,
                        'gst_percent' => 18,
                        'total_amount' => 118,
                    ]],
                ]],
            ]))
            ->assertCreated();

        $note = $response->json('debit_note');
        $this->assertSame('29-Karnataka', $note['place_of_supply']);
        $this->assertSame('Bengaluru Medicals', $note['customer_name']);
        $this->assertSame('29AAACB2212Q1ZX', $note['customer_gstin']);
        // Both sides of the line are the server's arithmetic, not the till's.
        $this->assertSame(118.0, (float) $note['lines'][0]['customer_line_total']);
        $this->assertSame(118.0, (float) $note['our_calculated_amount']);
        $this->assertSame('full', $note['lines'][0]['allocation_status']);
        $this->assertSame(
            '29-Karnataka',
            CustomerDebitNote::where('debit_note_number', 'DN-9002')->value('place_of_supply')
        );
    }
}
