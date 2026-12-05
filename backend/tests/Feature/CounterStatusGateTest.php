<?php

namespace Tests\Feature;

use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\Invoice;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T4.4 / ONL-007 — a counter the owner retired or locked refuses billing with
 * its own code, while its reads keep answering so the cashier can see why.
 */
class CounterStatusGateTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Counter $counter;
    private string $token;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Status Gate Store',
            'code' => 'CSG01',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->counter = Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Main Counter',
        ]);

        $issued = ActivationKey::generateForCounter($this->counter);
        $this->token = $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'],
            'device_uuid' => 'dev-csg-01',
        ])->assertOk()->json('device_token');
    }

    private function headers(): array
    {
        return ['X-Device-Token' => $this->token];
    }

    public function test_a_revoked_counter_bills_nothing_and_says_counter_revoked(): void
    {
        $this->counter->update(['status' => Counter::STATUS_REVOKED]);

        $this->postJson('/api/invoices', [], $this->headers())
            ->assertStatus(403)
            ->assertJsonPath('error', 'COUNTER_REVOKED');

        $this->postJson('/api/held-bills', [
            'items_count' => 1,
            'grand_total' => 10,
            'cart_payload' => [],
        ], $this->headers())->assertStatus(403)->assertJsonPath('error', 'COUNTER_REVOKED');

        $this->assertSame(0, Invoice::count());
    }

    public function test_a_locked_counter_bills_nothing_and_says_counter_locked(): void
    {
        $this->counter->update(['status' => Counter::STATUS_LOCKED]);

        $this->postJson('/api/invoices', [], $this->headers())
            ->assertStatus(403)
            ->assertJsonPath('error', 'COUNTER_LOCKED');
    }

    public function test_reads_continue_for_a_revoked_or_locked_counter(): void
    {
        $this->counter->update(['status' => Counter::STATUS_REVOKED]);

        $this->getJson('/api/invoices', $this->headers())->assertOk();
        $this->getJson('/api/held-bills', $this->headers())->assertOk();

        $this->counter->update(['status' => Counter::STATUS_LOCKED]);

        $this->getJson('/api/invoices', $this->headers())->assertOk();
        $this->getJson('/api/held-bills', $this->headers())->assertOk();
    }

    public function test_the_boot_document_names_the_counter_state(): void
    {
        $this->counter->update(['status' => Counter::STATUS_REVOKED]);
        $this->getJson('/api/counter/context', $this->headers())
            ->assertStatus(403)
            ->assertJsonPath('error', 'COUNTER_REVOKED');

        $this->counter->update(['status' => Counter::STATUS_LOCKED]);
        $this->getJson('/api/counter/context', $this->headers())
            ->assertStatus(403)
            ->assertJsonPath('error', 'COUNTER_LOCKED');
    }

    public function test_an_active_counter_still_reaches_its_own_validation(): void
    {
        $this->postJson('/api/invoices', [], $this->headers())->assertStatus(422);
    }
}
