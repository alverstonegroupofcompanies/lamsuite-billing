<?php

namespace Tests\Feature;

use App\Models\HeldBill;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T4.2 — a bill put on hold at one counter comes back whole at another, and the
 * recall consumes the hold without consuming a document number.
 */
class HeldBillCrossCounterTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    private array $cart = [
        'customer_id' => 'cust_walkin',
        'customer_name' => 'Walk-in Customer',
        'discount' => 12.5,
        'payment_mode' => 'cash',
        'lines' => [
            [
                'product_id' => 'prd_001',
                'batch_id' => 'bat_001',
                'qty' => 2,
                'unit_price' => 99.00,
                'gst_rate' => 12,
            ],
        ],
    ];

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Recall Store',
            'code' => 'RCL-01',
            'is_active' => true,
        ]);
    }

    /**
     * The guard resolves the counter from the request's counter_code, so every
     * call names the counter it speaks for in the URL.
     */
    private function url(string $path, string $code): string
    {
        return $path . (str_contains($path, '?') ? '&' : '?') . 'counter_code=' . $code;
    }

    private function storeHeaders(): array
    {
        return ['X-Store-Id' => (string) $this->store->id];
    }

    private function holdAt(string $code, array $overrides = []): string
    {
        return $this->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->postJson('/api/held-bills', array_merge([
                'counter_code' => $code,
                'held_by_user_name' => 'Priya',
                'customer_name' => 'Walk-in Customer',
                'items_count' => 1,
                'grand_total' => 211.68,
                'cart_payload' => $this->cart,
            ], $overrides))
            ->assertStatus(201)
            ->json('held_bill.id');
    }

    public function test_a_bill_held_at_one_counter_comes_back_whole_at_another(): void
    {
        $id = $this->holdAt('C01');

        // The other counter sees it in its list before touching anything.
        $listed = $this->withHeaders($this->storeHeaders())
            ->getJson($this->url('/api/held-bills', 'C02'))
            ->assertOk()
            ->json('held_bills');
        $this->assertCount(1, $listed);
        $this->assertSame($id, $listed[0]['id']);
        $this->assertSame('C01', $listed[0]['held_by_counter_id']);

        $claim = $this->withHeaders($this->storeHeaders())
            ->postJson($this->url("/api/held-bills/{$id}/claim", 'C02'))
            ->assertOk()
            ->assertJsonPath('held_bill.status', 'claimed')
            ->assertJsonPath('held_bill.claimed_by_counter_id', 'C02');

        // The cart arrives exactly as it was left, so the till can rebuild it.
        $this->assertEquals($this->cart, $claim->json('held_bill.cart_payload'));
        $this->assertSame('Priya', $claim->json('held_bill.held_by_user_name'));

        // The hold is consumed: neither counter lists it again, and nobody else
        // can claim it.
        $this->withHeaders($this->storeHeaders())
            ->getJson($this->url('/api/held-bills', 'C01'))
            ->assertOk()
            ->assertJsonCount(0, 'held_bills');
        $this->withHeaders($this->storeHeaders())
            ->getJson($this->url('/api/held-bills', 'C02'))
            ->assertOk()
            ->assertJsonCount(0, 'held_bills');
        $this->withHeaders($this->storeHeaders())
            ->postJson($this->url("/api/held-bills/{$id}/claim", 'C03'))
            ->assertStatus(409);

        $this->assertSame('claimed', HeldBill::find($id)->status);
    }

    public function test_the_holding_counter_may_take_its_own_bill_back(): void
    {
        $id = $this->holdAt('C01');

        $this->withHeaders($this->storeHeaders())
            ->postJson($this->url("/api/held-bills/{$id}/claim", 'C01'))
            ->assertOk()
            ->assertJsonPath('held_bill.claimed_by_counter_id', 'C01')
            ->assertJsonPath('held_bill.cart_payload.lines.0.qty', 2);
    }

    public function test_a_hold_and_its_recall_consume_no_document_number(): void
    {
        $id = $this->holdAt('C01');
        $this->withHeaders($this->storeHeaders())
            ->postJson($this->url("/api/held-bills/{$id}/claim", 'C02'))
            ->assertOk();

        $this->assertSame(0, DB::table('document_numbers')->count(), 'a recalled hold is a draft, not a bill');
        $this->assertSame(0, DB::table('document_sequences')->count(), 'no series was opened for a hold');
    }
}
