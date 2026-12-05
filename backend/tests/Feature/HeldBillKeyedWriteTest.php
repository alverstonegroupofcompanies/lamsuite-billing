<?php

namespace Tests\Feature;

use App\Models\HeldBill;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T3.2 (ONL-004 / R3): holding, claiming and dropping a bill are writes, so each
 * carries the till's command id. A save that timed out is asked about under the
 * same key and lands once — a cashier who pressed Hold twice does not get two
 * copies of the cart, and a counter that raced for a bill and never saw the answer
 * does not lose it to a second claim.
 */
class HeldBillKeyedWriteTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Keyed Hold Store',
            'code' => 'KHD-01',
            'is_active' => true,
        ]);
    }

    private function headers(string $key): array
    {
        return [
            'X-Store-Id' => (string) $this->store->id,
            'X-Idempotency-Key' => $key,
        ];
    }

    private function hold(string $key, array $overrides = [])
    {
        return $this->postJson('/api/held-bills', array_merge([
            'id' => 'hold-keyed-1',
            'items_count' => 2,
            'grand_total' => 99.00,
            'cart_payload' => ['lines' => [['product' => 'paracetamol', 'qty' => 1]]],
            'counter_code' => 'C01',
        ], $overrides), $this->headers($key));
    }

    private function claim(string $id, string $key, string $counterCode = 'C01')
    {
        return $this->postJson("/api/held-bills/{$id}/claim", ['counter_code' => $counterCode], $this->headers($key));
    }

    public function test_a_hold_needs_a_command_id(): void
    {
        $this->autoIdempotencyKey = false;

        $this->postJson('/api/held-bills', [
            'items_count' => 1,
            'grand_total' => 50.00,
            'cart_payload' => ['lines' => []],
        ], ['X-Store-Id' => (string) $this->store->id])
            ->assertStatus(422)
            ->assertJsonPath('code', 'IDEMPOTENCY_KEY_REQUIRED');

        $this->assertSame(0, HeldBill::count());
    }

    public function test_a_retried_hold_stores_the_cart_once(): void
    {
        $first = $this->hold('hold-key-a');
        $first->assertStatus(201)->assertJsonPath('held_bill.id', 'hold-keyed-1');

        $retry = $this->hold('hold-key-a');
        $retry->assertStatus(200)
            ->assertJsonPath('is_idempotent_replay', true)
            ->assertJsonPath('held_bill.id', 'hold-keyed-1');

        $this->assertSame(1, HeldBill::count());
    }

    public function test_a_retried_claim_moves_the_bill_once(): void
    {
        $this->hold('hold-key-b');

        $first = $this->claim('hold-keyed-1', 'claim-key-1', 'C02');
        $first->assertStatus(200)->assertJsonPath('held_bill.claimed_by_counter_id', 'C02');

        $retry = $this->claim('hold-keyed-1', 'claim-key-1', 'C02');
        $retry->assertStatus(200)
            ->assertJsonPath('is_idempotent_replay', true)
            ->assertJsonPath('held_bill.claimed_by_counter_id', 'C02');

        $this->assertSame('claimed', HeldBill::find('hold-keyed-1')->status);
    }

    public function test_a_claim_refused_may_retry_under_the_same_key(): void
    {
        $this->hold('hold-key-c', ['recall_scope' => 'counter']);

        $this->claim('hold-keyed-1', 'claim-key-2', 'C02')
            ->assertStatus(403)
            ->assertJsonPath('code', 'HELD_BILL_SCOPE');

        $this->assertSame('held', HeldBill::find('hold-keyed-1')->status);

        // The refusal filed nothing, so the counter that holds it can still take it back.
        $this->claim('hold-keyed-1', 'claim-key-2', 'C01')
            ->assertStatus(200)
            ->assertJsonPath('held_bill.claimed_by_counter_id', 'C01');
    }

    public function test_removing_a_held_bill_needs_a_command_id(): void
    {
        $this->hold('hold-key-d');

        $this->autoIdempotencyKey = false;
        $this->deleteJson('/api/held-bills/hold-keyed-1', [], ['X-Store-Id' => (string) $this->store->id])
            ->assertStatus(422)
            ->assertJsonPath('code', 'IDEMPOTENCY_KEY_REQUIRED');
        $this->assertSame('held', HeldBill::find('hold-keyed-1')->status);

        $this->deleteJson('/api/held-bills/hold-keyed-1', [], $this->headers('drop-key-1'))
            ->assertStatus(200);
        $this->assertSame('cancelled', HeldBill::find('hold-keyed-1')->status);
    }
}
