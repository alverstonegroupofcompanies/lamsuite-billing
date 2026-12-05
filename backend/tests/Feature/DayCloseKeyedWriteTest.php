<?php

namespace Tests\Feature;

use App\Models\Invoice;
use App\Models\Store;
use App\Models\StoreDayClose;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T3.2 (ONL-004 / R6): closing the day is a write, so it carries the till's command
 * id. A close whose answer never reached the counter may be asked again under the
 * same key without the day being consolidated a second time — and without the
 * figures moving under the cashier who is looking at them.
 */
class DayCloseKeyedWriteTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    private string $day = '2026-12-05';

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Day Close Store',
            'code' => 'DAY-01',
            'state_code' => '32',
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

    private function invoice(string $number, float $total): Invoice
    {
        return Invoice::create([
            'store_id' => $this->store->id,
            'module_key' => 'invoice',
            'invoice_number' => $number,
            'invoice_date' => $this->day,
            'grand_total' => $total,
            'paid_amount' => $total,
            'payment_mode' => 'Cash',
            'payment_status' => 'paid',
            'status' => 'issued',
        ]);
    }

    private function close(string $key)
    {
        return $this->postJson('/api/stores/day-close', ['close_date' => $this->day], $this->headers($key));
    }

    public function test_closing_the_day_needs_a_command_id(): void
    {
        $this->autoIdempotencyKey = false;

        $this->postJson('/api/stores/day-close', ['close_date' => $this->day], ['X-Store-Id' => (string) $this->store->id])
            ->assertStatus(422)
            ->assertJsonPath('code', 'IDEMPOTENCY_KEY_REQUIRED');

        $this->assertSame(0, StoreDayClose::count());
    }

    public function test_a_retried_close_consolidates_the_day_once(): void
    {
        $this->invoice('INV/2627/000001', 500.00);

        $first = $this->close('day-close-key-1');
        $first->assertStatus(200)->assertJsonPath('day_close.total_bills_count', 1);

        // A bill arrives after the close was filed; the retry replays the answer
        // the till was given rather than restating the day under its feet.
        $this->invoice('INV/2627/000002', 700.00);

        $retry = $this->close('day-close-key-1');
        $retry->assertStatus(200)
            ->assertJsonPath('is_idempotent_replay', true)
            ->assertJsonPath('day_close.total_bills_count', 1);

        $this->assertSame(1, StoreDayClose::count());
        $this->assertSame(1, StoreDayClose::first()->total_bills_count);
    }
}
