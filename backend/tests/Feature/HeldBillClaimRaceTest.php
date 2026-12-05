<?php

namespace Tests\Feature;

use App\Models\HeldBill;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T4.1: two counters racing for the same held bill produce one winner.
 *
 * True wall-clock parallelism needs the MySQL rig (T0.1); here the contract is
 * pinned two ways: ten claim attempts in a row leave exactly one winner, and
 * two guarded updates against the same row report one and zero affected rows.
 */
class HeldBillClaimRaceTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Race Store',
            'code' => 'RACE-01',
            'is_active' => true,
        ]);
    }

    private function heldBill(): string
    {
        $res = $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->postJson('/api/held-bills', [
                'counter_code' => 'C01',
                'items_count' => 1,
                'grand_total' => 50.00,
                'cart_payload' => ['lines' => []],
            ])->assertStatus(201);

        return $res->json('held_bill.id');
    }

    public function test_ten_claimants_leave_exactly_one_winner(): void
    {
        $id = $this->heldBill();

        $winners = [];

        foreach (range(1, 10) as $attempt) {
            $code = 'C' . str_pad((string) $attempt, 2, '0', STR_PAD_LEFT);

            $res = $this->withHeader('X-Store-Id', (string) $this->store->id)
                ->postJson("/api/held-bills/{$id}/claim", ['counter_code' => $code]);

            if ($res->status() === 200) {
                $winners[] = $res->json('held_bill.claimed_by_counter_id');
            } else {
                $res->assertStatus(409);
            }
        }

        $this->assertCount(1, $winners);
        $this->assertSame('claimed', HeldBill::find($id)->status);
        $this->assertSame($winners[0], HeldBill::find($id)->claimed_by_counter_id);
    }

    public function test_the_guarded_update_is_the_race_breaker(): void
    {
        $id = $this->heldBill();

        $guard = fn () => HeldBill::where('store_id', $this->store->id)
            ->where('id', $id)
            ->where('status', 'held')
            ->update(['status' => 'claimed', 'claimed_by_counter_id' => 'CX']);

        $this->assertSame(1, $guard());
        $this->assertSame(0, $guard());
    }
}
