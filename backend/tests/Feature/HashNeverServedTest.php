<?php

namespace Tests\Feature;

use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T4.3 — no hash, and no PIN, leaves the server in phase 1.
 *
 * Every counter-scoped answer a till can read is serialized here and searched
 * for a bcrypt payload or for the PIN itself. The manifest admits which caches
 * would exist; it does not ship any of them.
 */
class HashNeverServedTest extends TestCase
{
    use RefreshDatabase;

    private const PIN = '582913';

    private int $storeId;
    private Counter $counter;
    private string $token;

    protected function setUp(): void
    {
        parent::setUp();

        $store = Store::create([
            'name' => 'Hash Never Served Store',
            'code' => 'HNS01',
            'state_code' => '32',
            'is_active' => true,
        ]);
        $this->storeId = $store->id;

        $this->counter = Counter::create([
            'store_id' => $store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Main Counter',
        ]);

        $issued = ActivationKey::generateForCounter($this->counter);
        $this->token = $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'],
            'device_uuid' => 'dev-hns-01',
        ])->assertOk()->json('device_token');

        $owner = User::create([
            'name' => 'Owner',
            'email' => 'hns-owner@test.in',
            'password' => bcrypt('password123'),
            'role' => 'store_owner',
            'store_id' => $store->id,
        ]);

        $this->actingAs($owner, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $store->id])
            ->postJson("/api/admin/counters/{$this->counter->id}/unlock-pin/reset", ['pin' => self::PIN])
            ->assertOk();
    }

    private function assertNoCredentialLeaked(string $content, string $door): void
    {
        $this->assertStringNotContainsString(self::PIN, $content, "{$door} repeated the PIN");
        $this->assertStringNotContainsString('$2y$', $content, "{$door} served a bcrypt hash");
        $this->assertStringNotContainsString('unlock_pin_hash', $content, "{$door} named the hash column");
        $this->assertStringNotContainsString('password_hash', $content, "{$door} served a password hash");
        $this->assertStringNotContainsString('pin_hash', $content, "{$door} served a PIN hash");
    }

    private function headers(): array
    {
        return ['X-Device-Token' => $this->token];
    }

    public function test_the_counter_context_admits_a_pin_exists_and_nothing_more(): void
    {
        $res = $this->getJson('/api/counter/context', $this->headers())->assertOk();

        $this->assertTrue($res->json('locking.unlock.pin_set'));
        $this->assertSame(0, $res->json('locking.unlock.failed_attempts'));
        $this->assertNull($res->json('locking.unlock.locked_until'));
        $this->assertNoCredentialLeaked($res->getContent(), 'counter context');
    }

    public function test_the_context_names_every_cache_as_not_shipped(): void
    {
        $entries = $this->getJson('/api/counter/context', $this->headers())
            ->assertOk()
            ->json('credentials');

        $this->assertCount(5, $entries);

        foreach ($entries as $entry) {
            $this->assertFalse($entry['available'], "{$entry['kind']} must not be downloadable");
            $this->assertNull($entry['url']);
            $this->assertSame('not_shipped', $entry['offline_verification']);
        }

        $kinds = array_column($entries, 'kind');
        $this->assertContains('counter_unlock', $kinds);
        $this->assertContains('approver_pins', $kinds);
    }

    public function test_an_unlock_refusal_names_the_policy_and_never_the_credential(): void
    {
        $wrong = $this->postJson('/api/counter/unlock', ['pin' => '999999'], $this->headers())
            ->assertStatus(422);

        $this->assertNoCredentialLeaked($wrong->getContent(), 'wrong-PIN refusal');

        $right = $this->postJson('/api/counter/unlock', ['pin' => self::PIN], $this->headers())
            ->assertOk();

        $this->assertNoCredentialLeaked($right->getContent(), 'unlock success');
    }

    public function test_no_counter_answer_carries_the_pin_even_while_the_till_is_locked_out(): void
    {
        for ($attempt = 1; $attempt <= 5; $attempt++) {
            $res = $this->postJson('/api/counter/unlock', ['pin' => '999999'], $this->headers());
        }
        $res->assertStatus(423);

        $this->assertNoCredentialLeaked($res->getContent(), 'lockout refusal');
        $this->assertNoCredentialLeaked(
            $this->getJson('/api/counter/context', $this->headers())->assertOk()->getContent(),
            'context after lockout'
        );
    }
}
