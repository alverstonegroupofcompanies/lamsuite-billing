<?php

namespace Tests\Feature;

use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T3.2 (ONL-004 / R3): the till's Staff panel files accounts, unlocks and PIN
 * resets, and every one of those is a write — so each carries a command id.
 *
 * A create whose answer was lost is the worst case to repeat: the counter would
 * otherwise end up with two cashiers, or with a name the server refuses as a
 * duplicate email and a cashier who cannot get in. Asked about under the same key
 * the first answer comes back instead.
 */
class StaffKeyedWriteTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private string $token;
    private User $cashier;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Keyed Staff Store',
            'code' => 'KST',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $counter = Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Front Counter',
        ]);

        $issued = ActivationKey::generateForCounter($counter);
        $this->token = $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'],
            'device_uuid' => 'dev-keyed-staff',
        ])->assertOk()->json('device_token');

        $this->cashier = User::create([
            'name' => 'Locked Cashier',
            'email' => 'keyed.cashier@test.in',
            'password' => bcrypt('password123'),
            'role' => 'cashier',
            'store_id' => $this->store->id,
            'failed_login_attempts' => 5,
            'locked_until' => now()->addMinutes(20),
        ]);
    }

    private function headers(string $key): array
    {
        return ['X-Device-Token' => $this->token, 'X-Idempotency-Key' => $key];
    }

    private function create(string $key, string $email = 'keyed-cashier@test.in')
    {
        return $this->postJson('/api/till/staff', [
            'name' => 'Keyed Cashier',
            'email' => $email,
            'password' => 'password123',
            'pin' => '246813',
            'role' => 'cashier',
        ], $this->headers($key));
    }

    public function test_a_staff_account_needs_a_command_id(): void
    {
        $this->autoIdempotencyKey = false;

        $this->postJson('/api/till/staff', [
            'name' => 'Unkeyed Cashier',
            'email' => 'unkeyed@test.in',
            'password' => 'password123',
            'role' => 'cashier',
        ], ['X-Device-Token' => $this->token])
            ->assertStatus(422)
            ->assertJsonPath('code', 'IDEMPOTENCY_KEY_REQUIRED');

        $this->assertNull(User::where('email', 'unkeyed@test.in')->first());
    }

    public function test_a_retried_create_makes_one_account(): void
    {
        $first = $this->create('staff-create-a');
        $first->assertStatus(201)->assertJsonPath('email', 'keyed-cashier@test.in');

        $retry = $this->create('staff-create-a');
        $retry->assertStatus(200)
            ->assertJsonPath('is_idempotent_replay', true)
            ->assertJsonPath('email', 'keyed-cashier@test.in');

        $this->assertSame(1, User::where('email', 'keyed-cashier@test.in')->count());
    }

    public function test_a_retried_unlock_unlocks_once(): void
    {
        $route = "/api/till/staff/{$this->cashier->id}/unlock";

        $this->postJson($route, [], $this->headers('staff-unlock-a'))
            ->assertStatus(200);
        $this->cashier->refresh();
        $this->assertNull($this->cashier->locked_until);
        $this->assertSame(0, (int) $this->cashier->failed_login_attempts);

        // Re-lock it by hand: a replay of the first command must not clear this.
        $this->cashier->update(['locked_until' => now()->addMinutes(20), 'failed_login_attempts' => 4]);

        $this->postJson($route, [], $this->headers('staff-unlock-a'))
            ->assertStatus(200)
            ->assertJsonPath('is_idempotent_replay', true);
        $this->cashier->refresh();
        $this->assertNotNull($this->cashier->locked_until);
        $this->assertSame(4, (int) $this->cashier->failed_login_attempts);
    }

    public function test_a_refused_create_may_retry_under_the_same_key(): void
    {
        // A till may not create a Super Admin, and the refusal filed nothing, so
        // the key is still free for the corrected command the operator meant.
        $this->postJson('/api/till/staff', [
            'name' => 'Wider Than A Counter',
            'email' => 'tsar@test.in',
            'password' => 'password123',
            'role' => 'super_admin',
        ], $this->headers('staff-create-b'))->assertStatus(403);

        $this->assertNull(User::where('email', 'tsar@test.in')->first());

        $this->postJson('/api/till/staff', [
            'name' => 'Corrected Cashier',
            'email' => 'corrected@test.in',
            'password' => 'password123',
            'role' => 'cashier',
        ], $this->headers('staff-create-b'))
            ->assertStatus(201);

        $this->assertSame(1, User::where('email', 'corrected@test.in')->count());
    }
}
