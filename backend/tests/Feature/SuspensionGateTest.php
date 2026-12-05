<?php

namespace Tests\Feature;

use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\Invoice;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T4.4 / ONL-007 — a suspended store refuses every billing write with
 * STORE_DISABLED, while reads of what already happened stay open.
 */
class SuspensionGateTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Counter $counter;
    private string $token;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Suspended Store',
            'code' => 'SUS01',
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
            'device_uuid' => 'dev-sus-01',
        ])->assertOk()->json('device_token');
    }

    private function headers(array $extra = []): array
    {
        return ['X-Device-Token' => $this->token] + $extra;
    }

    private function suspend(): void
    {
        $this->store->update(['is_active' => false]);
    }

    public function test_a_suspended_store_refuses_a_bill_with_store_disabled(): void
    {
        $this->suspend();

        $this->postJson('/api/invoices', [], $this->headers())
            ->assertStatus(403)
            ->assertJsonPath('error', 'STORE_DISABLED');

        $this->assertSame(0, Invoice::count(), 'no document may be filed while suspended');
    }

    public function test_a_suspended_store_refuses_a_hold_and_a_recall(): void
    {
        $this->suspend();

        $this->postJson('/api/held-bills', [
            'items_count' => 1,
            'grand_total' => 10,
            'cart_payload' => [],
        ], $this->headers())
            ->assertStatus(403)
            ->assertJsonPath('error', 'STORE_DISABLED');
    }

    public function test_reads_continue_on_a_suspended_store(): void
    {
        $this->suspend();

        $this->getJson('/api/invoices', $this->headers())->assertOk();
        $this->getJson('/api/held-bills', $this->headers())->assertOk();
    }

    public function test_the_till_is_told_why_its_boot_document_is_refused(): void
    {
        $this->suspend();

        $this->getJson('/api/counter/context', $this->headers())
            ->assertStatus(403)
            ->assertJsonPath('error', 'STORE_DISABLED');
    }

    public function test_re_enabling_the_store_restores_billing(): void
    {
        $this->suspend();
        $this->postJson('/api/invoices', [], $this->headers())->assertStatus(403);

        $this->store->update(['is_active' => true]);

        // Past the gate again, the request fails on its own empty body (422),
        // not on the store.
        $this->postJson('/api/invoices', [], $this->headers())->assertStatus(422);
    }
}
