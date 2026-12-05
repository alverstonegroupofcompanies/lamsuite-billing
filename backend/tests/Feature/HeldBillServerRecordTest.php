<?php

namespace Tests\Feature;

use App\Models\HeldBill;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T4.1: a held bill is a server record, not a counter-local file. The counter
 * that holds it is the one the server authenticated; a bill held privately at
 * one counter cannot be claimed at another; holding is store-scoped.
 */
class HeldBillServerRecordTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Hold Store',
            'code' => 'HLD-01',
            'is_active' => true,
        ]);
    }

    private function hold(array $overrides = [])
    {
        return $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->postJson('/api/held-bills', array_merge([
                'items_count' => 2,
                'grand_total' => 99.00,
                'cart_payload' => ['lines' => []],
            ], $overrides));
    }

    public function test_the_store_scope_lets_any_counter_claim(): void
    {
        $hold = $this->hold(['counter_code' => 'C01']);
        $hold->assertStatus(201)->assertJsonPath('held_bill.recall_scope', 'store');
        $id = $hold->json('held_bill.id');

        $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->postJson("/api/held-bills/{$id}/claim", ['counter_code' => 'C02'])
            ->assertStatus(200)
            ->assertJsonPath('held_bill.status', 'claimed')
            ->assertJsonPath('held_bill.claimed_by_counter_id', 'C02');
    }

    public function test_a_counter_scoped_bill_refuses_other_counters(): void
    {
        $hold = $this->hold([
            'counter_code' => 'C01',
            'recall_scope' => 'counter',
        ]);
        $hold->assertStatus(201)->assertJsonPath('held_bill.recall_scope', 'counter');
        $id = $hold->json('held_bill.id');

        $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->postJson("/api/held-bills/{$id}/claim", ['counter_code' => 'C02'])
            ->assertStatus(403)
            ->assertJsonPath('code', 'HELD_BILL_SCOPE');

        $this->assertSame('held', HeldBill::find($id)->status);

        // The counter that held it may take it back.
        $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->postJson("/api/held-bills/{$id}/claim", ['counter_code' => 'C01'])
            ->assertStatus(200)
            ->assertJsonPath('held_bill.claimed_by_counter_id', 'C01');
    }

    public function test_the_holder_is_the_authenticated_counter_not_a_body_field(): void
    {
        $hold = $this->hold([
            'counter_code' => 'C02',
            'held_by_counter_id' => 'C99',
        ]);

        $hold->assertStatus(201)->assertJsonPath('held_bill.held_by_counter_id', 'C02');
        $this->assertSame('C02', HeldBill::firstOrFail()->held_by_counter_id);
    }

    public function test_a_held_bill_belongs_to_one_store(): void
    {
        $hold = $this->hold(['id' => 'hold-belonging-1', 'counter_code' => 'C01']);
        $hold->assertStatus(201);

        $other = Store::create([
            'name' => 'Other Hold Store',
            'code' => 'HLD-02',
            'is_active' => true,
        ]);

        $this->withHeader('X-Store-Id', (string) $other->id)
            ->getJson('/api/held-bills')
            ->assertStatus(200)
            ->assertJsonCount(0, 'held_bills');

        $this->withHeader('X-Store-Id', (string) $other->id)
            ->postJson('/api/held-bills/hold-belonging-1/claim', ['counter_code' => 'C01'])
            ->assertStatus(404);
    }
}
