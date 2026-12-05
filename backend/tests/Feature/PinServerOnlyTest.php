<?php

namespace Tests\Feature;

use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T4.3 — every PIN stays on the server in phase 1.
 *
 * The credential-cache doors that once shipped password/PIN hashes to a till are
 * gone, and the one surviving check is the counter unlock: it verifies, counts
 * attempts and locks out here, so a till without a connection can neither learn
 * a hash nor guess without consequence.
 */
class PinServerOnlyTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private User $owner;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Server Only Store',
            'code' => 'SRV01',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->owner = User::create([
            'name' => 'Owner',
            'email' => 'server-only-owner@test.in',
            'password' => bcrypt('password123'),
            'role' => 'store_owner',
            'store_id' => $this->store->id,
        ]);
    }

    /** @return array{counter:Counter, token:string} */
    private function claimCounter(string $counterCode = 'C01'): array
    {
        $counter = Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => $counterCode,
            'counter_name' => "{$counterCode} Counter",
        ]);

        $issued = ActivationKey::generateForCounter($counter);

        $claim = $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'],
            'device_uuid' => "dev-{$counterCode}",
        ])->assertOk()->json();

        return ['counter' => $counter, 'token' => $claim['device_token']];
    }

    private function setPin(Counter $counter, string $pin): void
    {
        $this->actingAs($this->owner, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->postJson("/api/admin/counters/{$counter->id}/unlock-pin/reset", ['pin' => $pin])
            ->assertOk();
    }

    public function test_the_offline_credential_cache_doors_no_longer_exist(): void
    {
        $claimed = $this->claimCounter();

        $this->getJson('/api/credentials/offline-cache', ['X-Device-Token' => $claimed['token']])
            ->assertNotFound();
        $this->getJson('/api/staff/offline-cache', ['X-Device-Token' => $claimed['token']])
            ->assertNotFound();
    }

    public function test_a_wrong_pin_is_refused_by_the_server_with_its_own_countdown(): void
    {
        $claimed = $this->claimCounter();
        $this->setPin($claimed['counter'], '582913');

        for ($attempt = 1; $attempt <= 4; $attempt++) {
            $this->postJson('/api/counter/unlock', ['pin' => '999999'], ['X-Device-Token' => $claimed['token']])
                ->assertStatus(422)
                ->assertJson([
                    'success' => false,
                    'code' => 'INVALID_UNLOCK_PIN',
                    'remaining_attempts' => 5 - $attempt,
                ]);
        }

        $this->assertSame(4, $claimed['counter']->fresh()->unlock_failed_attempts);
    }

    public function test_the_fifth_wrong_pin_locks_the_counter_on_the_server_not_on_the_till(): void
    {
        $claimed = $this->claimCounter();
        $this->setPin($claimed['counter'], '582913');

        for ($attempt = 1; $attempt <= 4; $attempt++) {
            $this->postJson('/api/counter/unlock', ['pin' => '999999'], ['X-Device-Token' => $claimed['token']])
                ->assertStatus(422);
        }

        $this->postJson('/api/counter/unlock', ['pin' => '999999'], ['X-Device-Token' => $claimed['token']])
            ->assertStatus(423)
            ->assertJson([
                'success' => false,
                'code' => 'counter_unlock_locked',
                'remaining_attempts' => 0,
            ]);

        $fresh = $claimed['counter']->fresh();
        $this->assertNotNull($fresh->unlock_locked_until);
        $this->assertGreaterThan(now(), $fresh->unlock_locked_until);
    }

    public function test_a_till_that_never_reaches_the_server_cannot_verify_a_pin_at_all(): void
    {
        $claimed = $this->claimCounter();
        $this->setPin($claimed['counter'], '582913');

        // The only way to spend the PIN is this door, and it speaks to the
        // server: a request without the counter's device token is refused even
        // when it knows the right PIN.
        $this->postJson('/api/counter/unlock', ['pin' => '582913'])->assertUnauthorized();

        $this->assertSame(0, $claimed['counter']->fresh()->unlock_failed_attempts);
        $this->assertNull($claimed['counter']->fresh()->unlock_locked_until);
    }
}
