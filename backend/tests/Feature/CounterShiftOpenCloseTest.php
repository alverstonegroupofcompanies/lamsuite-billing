<?php

namespace Tests\Feature;

use App\Models\Counter;
use App\Models\CounterShift;
use App\Models\Expense;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * SHF-01: opening and closing a shift is the counter's own drawer. The server
 * derives the sales figures from the money it booked, not from what the till typed.
 */
class CounterShiftOpenCloseTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Counter $counter;
    private Product $product;
    private ProductBatch $batch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Shift Store',
            'code' => 'SHIFT1',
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
            'device_uuid' => 'uuid_shift_c01',
            'unlock_pin_hash' => Hash::make('1234'),
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Shift Tablet',
            'current_stock' => 100,
            'mrp' => 100.00,
            'sel_rate' => 100.00,
            'gst_percent' => 0.00,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'BCH-SH-1',
            'expiry_date' => '2027-12-31',
            'stock_qty' => 100,
            'mrp' => 100.00,
            'selling_rate' => 100.00,
        ]);
    }

    private function headers(): array
    {
        return ['X-Store-Id' => (string) $this->store->id, 'X-Device-UUID' => 'uuid_shift_c01'];
    }

    private function open(float $float = 1000.00)
    {
        // Headers go on the call, not through withHeaders: a key left in the
        // test's default headers rides every later request and collides with it.
        return $this->postJson('/api/counter/shift/open', [
            'pin' => '1234',
            'opening_float' => $float,
        ], $this->headers() + $this->key('open'));
    }

    /** R3: a drawer write carries the till's command id, so a retry replays it. */
    private function key(string $what): array
    {
        static $n = 0;
        $n++;

        return ['X-Idempotency-Key' => "shift_{$what}_{$n}"];
    }

    private function movement(array $body, ?array $headers = null)
    {
        return $this->postJson('/api/counter/shift/movement', $body, $this->headers() + ($headers ?? $this->key('move')));
    }

    private function sell(float $amount, string $mode, ?string $reference = null): void
    {
        static $n = 0;
        $n++;
        $externalId = 'ext_shift_' . $n;

        $line = ['mode' => $mode, 'amount' => $amount];
        if ($reference !== null) {
            $line['reference_no'] = $reference;
        }

        $res = $this->postJson('/api/invoices', [
            'external_id' => $externalId,
            'idempotency_key' => $externalId,
            'counter_code' => 'C01',
            'customer_name' => 'Walk-in Customer',
            'payments' => [$line],
            'items' => [[
                'product_id' => $this->product->id,
                'batch_id' => $this->batch->id,
                'batch_no' => 'BCH-SH-1',
                'qty' => $amount / 100,
                'units_per_pack' => 1,
                'unit_price' => 100.00,
                'gst_percent' => 0.00,
            ]],
        ]);
        $res->assertStatus(201);
    }

    /**
     * T3.2 — the till no longer keeps a drawer of its own, so the money it takes in
     * and sends to the safe has to be booked on the server's shift row. The figures
     * the panel shows while the drawer stands open are the same ones the close will
     * settle against.
     */
    public function test_a_float_in_and_a_cash_drop_move_the_live_drawer(): void
    {
        $this->open(1000.00)->assertStatus(200);

        $in = $this->movement(['pin' => '1234', 'kind' => 'cash_in', 'amount' => 500.00, 'reason' => 'Extra float']);
        $in->assertStatus(200);
        $this->assertEqualsWithDelta(500.00, (float) $in->json('shift.cash_in'), 0.01);
        $this->assertEqualsWithDelta(1500.00, (float) $in->json('expected_cash'), 0.01);

        $drop = $this->movement(['pin' => '1234', 'kind' => 'cash_drop', 'amount' => 300.00, 'reason' => 'Bank deposit']);
        $drop->assertStatus(200);
        $this->assertEqualsWithDelta(300.00, (float) $drop->json('shift.cash_drops'), 0.01);
        $this->assertEqualsWithDelta(1200.00, (float) $drop->json('expected_cash'), 0.01);

        $this->sell(115.00, 'Cash');

        $res = $this->close(['closing_cash_actual' => 1315.00])->assertStatus(200);
        $this->assertEqualsWithDelta(1315.00, (float) $res->json('expected_cash'), 0.01);
        $this->assertEqualsWithDelta(0.00, (float) $res->json('variance'), 0.01);

        $shift = CounterShift::where('counter_id', $this->counter->id)->latest('id')->firstOrFail();
        $this->assertEqualsWithDelta(500.00, (float) $shift->cash_in, 0.01);
        $this->assertEqualsWithDelta(300.00, (float) $shift->cash_drops, 0.01);
    }

    public function test_a_movement_needs_this_counters_pin(): void
    {
        $this->open(1000.00)->assertStatus(200);

        $res = $this->movement(['pin' => '9999', 'kind' => 'cash_in', 'amount' => 500.00]);
        $res->assertStatus(422)->assertJsonPath('code', 'INVALID_UNLOCK_PIN');

        $this->assertEqualsWithDelta(
            0.00,
            (float) CounterShift::where('counter_id', $this->counter->id)->value('cash_in'),
            0.01
        );
    }

    public function test_a_movement_needs_a_shift_standing_open(): void
    {
        $this->movement(['pin' => '1234', 'kind' => 'cash_in', 'amount' => 500.00])
            ->assertStatus(409)
            ->assertJsonPath('code', 'shift_not_open');
    }

    /**
     * R3: a Record button that got no answer must not send the same ₹300 to the
     * safe twice, so the movement door takes the till's command id.
     */
    public function test_a_retried_movement_books_the_drawer_once(): void
    {
        $this->open(1000.00)->assertStatus(200);

        $body = ['pin' => '1234', 'kind' => 'cash_drop', 'amount' => 300.00, 'reason' => 'Bank deposit'];
        $headers = $this->key('drop');

        $first = $this->movement($body, $headers)->assertStatus(200);
        $this->assertEqualsWithDelta(700.00, (float) $first->json('expected_cash'), 0.01);

        $again = $this->movement($body, $headers)->assertStatus(200);
        $this->assertEqualsWithDelta(700.00, (float) $again->json('expected_cash'), 0.01);
        $this->assertEqualsWithDelta(
            300.00,
            (float) CounterShift::where('counter_id', $this->counter->id)->value('cash_drops'),
            0.01
        );
    }

    public function test_a_movement_without_a_command_id_is_refused(): void
    {
        $this->open(1000.00)->assertStatus(200);

        $this->autoIdempotencyKey = false;
        $this->withHeaders($this->headers())->postJson('/api/counter/shift/movement', [
            'pin' => '1234',
            'kind' => 'cash_in',
            'amount' => 500.00,
        ])->assertStatus(422)->assertJsonPath('code', 'IDEMPOTENCY_KEY_REQUIRED');
        $this->autoIdempotencyKey = true;
    }

    /**
     * EXP-01/SHF-01: a cash expense was already only ever deducted at close, so a
     * panel reading the live drawer showed money that had left it. The expected
     * figure is one answer, open or closed.
     */
    public function test_the_live_drawer_already_subtracts_a_cash_expense(): void
    {
        $this->open(1000.00)->assertStatus(200);

        Expense::create([
            'store_id' => $this->store->id,
            'counter_id' => $this->counter->id,
            'expense_head' => 'Tea',
            'amount' => 50.00,
            'payment_mode' => 'Cash',
            'expense_date' => now()->toDateString(),
        ]);

        $this->sell(115.00, 'Cash');

        $res = $this->withHeaders($this->headers())->getJson('/api/counter/shift')->assertStatus(200);
        $this->assertEqualsWithDelta(1065.00, (float) $res->json('expected_cash'), 0.01);
    }

    private function close(array $overrides = [])
    {
        return $this->postJson('/api/counter/shift/close', array_merge([
            'pin' => '1234',
            'closing_cash_actual' => 1100.00,
        ], $overrides), $this->headers() + $this->key('close'));
    }

    public function test_open_then_close_computes_expected_cash_from_documents(): void
    {
        $this->open(1000.00)->assertStatus(200);

        $this->sell(115.00, 'Cash');
        $this->sell(230.00, 'UPI', 'UTR-SHIFT-1');

        $res = $this->close(['cash_sales' => 0, 'digital_sales' => 0]);
        $res->assertStatus(200);

        $this->assertEqualsWithDelta(1115.00, (float) $res->json('expected_cash'), 0.01);
        $this->assertEqualsWithDelta(-15.00, (float) $res->json('variance'), 0.01);

        $shift = CounterShift::where('counter_id', $this->counter->id)->latest('id')->firstOrFail();
        $this->assertSame('closed', $shift->status);
        $this->assertEqualsWithDelta(115.00, (float) $shift->cash_sales, 0.01);
        $this->assertEqualsWithDelta(230.00, (float) $shift->digital_sales, 0.01);
        $this->assertEqualsWithDelta(1115.00, (float) $shift->expected_cash, 0.01);
        $this->assertEqualsWithDelta(-15.00, (float) $shift->closing_discrepancy, 0.01);
    }

    public function test_client_sales_figures_are_ignored_on_online_close(): void
    {
        $this->open(1000.00)->assertStatus(200);
        $this->sell(115.00, 'Cash');

        $res = $this->close([
            'closing_cash_actual' => 1100.00,
            'cash_sales' => 9999.00,
            'digital_sales' => 8888.00,
            'cash_refunds' => 777.00,
        ]);
        $res->assertStatus(200);

        $this->assertEqualsWithDelta(1115.00, (float) $res->json('expected_cash'), 0.01);
        $this->assertEqualsWithDelta(9999.00, (float) $res->json('ignored_client_totals.cash_sales'), 0.01);

        $shift = CounterShift::where('counter_id', $this->counter->id)->latest('id')->firstOrFail();
        $this->assertEqualsWithDelta(115.00, (float) $shift->cash_sales, 0.01);
        $this->assertEqualsWithDelta(0.00, (float) $shift->digital_sales, 0.01);
        $this->assertEqualsWithDelta(0.00, (float) $shift->cash_refunds, 0.01);
    }

    public function test_open_idempotent_when_shift_already_open(): void
    {
        $this->open(1000.00)->assertStatus(200);
        $again = $this->open(500.00);

        $again->assertStatus(200)->assertJson(['already_open' => true]);
        $this->assertSame(1, CounterShift::where('counter_id', $this->counter->id)->count());
        $this->assertEqualsWithDelta(1000.00, (float) CounterShift::first()->opening_float, 0.01);
    }

    public function test_cash_expense_reduces_expected_cash(): void
    {
        $this->open(1000.00)->assertStatus(200);
        $this->sell(115.00, 'Cash');

        Expense::create([
            'store_id' => $this->store->id,
            'counter_id' => $this->counter->id,
            'expense_head' => 'Tea',
            'amount' => 50.00,
            'payment_mode' => 'Cash',
            'expense_date' => now()->toDateString(),
        ]);

        $res = $this->close(['closing_cash_actual' => 1065.00]);
        $res->assertStatus(200);

        $this->assertDatabaseHas('expenses', [
            'store_id' => $this->store->id,
            'counter_id' => (string) $this->counter->id,
            'amount' => 50.00,
        ]);

        $this->assertEqualsWithDelta(1065.00, (float) $res->json('expected_cash'), 0.01);
        $this->assertEqualsWithDelta(0.00, (float) $res->json('variance'), 0.01);
        $this->assertEqualsWithDelta(50.00, (float) $res->json('server_tally.cash_expenses'), 0.01);
    }

    /**
     * SHF-01: a counter that opens, closes and reopens on the same calendar day
     * must not be handed the whole day's money twice.
     */
    public function test_a_second_shift_the_same_day_counts_only_its_own_drawer(): void
    {
        $this->open(1000.00)->assertStatus(200);
        $this->sell(115.00, 'Cash');
        $this->close(['closing_cash_actual' => 1115.00])->assertStatus(200);

        $this->travel(5)->minutes();

        $this->open(500.00)->assertStatus(200);
        $this->sell(200.00, 'Cash');
        $res = $this->close(['closing_cash_actual' => 700.00]);
        $res->assertStatus(200);

        $this->assertEqualsWithDelta(700.00, (float) $res->json('expected_cash'), 0.01);
        $this->assertEqualsWithDelta(0.00, (float) $res->json('variance'), 0.01);

        $shift = CounterShift::where('counter_id', $this->counter->id)->latest('id')->firstOrFail();
        $this->assertEqualsWithDelta(200.00, (float) $shift->cash_sales, 0.01);
        $this->assertEqualsWithDelta(500.00, (float) $res->json('server_tally.opening_float'), 0.01);
        $this->assertEqualsWithDelta(700.00, (float) $res->json('server_tally.expected_cash'), 0.01);
    }

    public function test_the_server_tally_counts_cash_put_in_and_dropped(): void
    {
        $this->open(500.00)->assertStatus(200);
        $this->sell(100.00, 'Cash');
        CounterShift::where('counter_id', $this->counter->id)->latest('id')->firstOrFail()
            ->update(['cash_in' => 40, 'cash_drops' => 100]);

        $res = $this->close(['closing_cash_actual' => 540.00]);

        $this->assertEqualsWithDelta(540.00, (float) $res->assertOk()->json('expected_cash'), 0.01);
        $this->assertEqualsWithDelta(540.00, (float) $res->json('server_tally.expected_cash'), 0.01);
    }
}
