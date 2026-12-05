<?php

namespace Tests\Feature;

use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\DocumentDraft;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T3.2 (ONL-004 / R3): the cart autosave is a write like any other, so it carries
 * the till's command id.
 *
 * An autosave is the write most likely to be retried blindly — it fires from a
 * timer, and a slow link means the till never learns the first one landed. The
 * cost of running it twice is a version bump that makes the *next* real keystroke
 * look stale, so the second attempt under the same key has to be an answer rather
 * than an action. A new keystroke is a new command and gets a new key.
 */
class DraftKeyedWriteTest extends TestCase
{
    use RefreshDatabase;

    private string $token;

    protected function setUp(): void
    {
        parent::setUp();

        $store = Store::create([
            'name' => 'Keyed Draft Store',
            'code' => 'KDR',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $counter = Counter::create([
            'store_id' => $store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Front Counter',
        ]);

        $issued = ActivationKey::generateForCounter($counter);
        $this->token = $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'],
            'device_uuid' => 'dev-keyed-draft',
        ])->assertOk()->json('device_token');
    }

    private function headers(string $key): array
    {
        return ['X-Device-Token' => $this->token, 'X-Idempotency-Key' => $key];
    }

    private function save(string $key, string $id = 'cart-1', array $payload = ['lines' => [['sku' => 'A', 'qty' => 1]]])
    {
        return $this->putJson("/api/drafts/{$id}", [
            'cart_payload' => $payload,
            'items_count' => count($payload['lines']),
            'grand_total' => 100.50,
        ], $this->headers($key));
    }

    public function test_an_autosave_needs_a_command_id(): void
    {
        $this->autoIdempotencyKey = false;

        $this->putJson('/api/drafts/cart-unkeyed', ['cart_payload' => ['lines' => []]], ['X-Device-Token' => $this->token])
            ->assertStatus(422)
            ->assertJsonPath('code', 'IDEMPOTENCY_KEY_REQUIRED');

        $this->assertNull(DocumentDraft::find('cart-unkeyed'));
    }

    public function test_a_discard_needs_a_command_id(): void
    {
        $this->autoIdempotencyKey = false;

        $this->save('draft-open-a', 'cart-keep')->assertStatus(201);
        $before = DocumentDraft::find('cart-keep')->version;

        $this->deleteJson('/api/drafts/cart-keep', [], ['X-Device-Token' => $this->token])
            ->assertStatus(422)
            ->assertJsonPath('code', 'IDEMPOTENCY_KEY_REQUIRED');
        $this->assertSame(DocumentDraft::OPEN, DocumentDraft::find('cart-keep')->status);
        $this->assertSame($before, DocumentDraft::find('cart-keep')->version);
    }

    public function test_a_retried_autosave_moves_the_cart_once(): void
    {
        $first = $this->save('draft-save-a');
        $first->assertStatus(201)->assertJsonPath('draft.version', 1);

        $retry = $this->save('draft-save-a');
        $retry->assertStatus(200)
            ->assertJsonPath('is_idempotent_replay', true)
            ->assertJsonPath('draft.version', 1);
        $this->assertSame(1, DocumentDraft::find('cart-1')->version);
        $this->assertSame(1, DocumentDraft::count());
    }

    public function test_the_next_keystroke_is_a_new_command(): void
    {
        $this->save('draft-save-b')->assertStatus(201);

        $this->putJson('/api/drafts/cart-1', [
            'cart_payload' => ['lines' => [['sku' => 'A', 'qty' => 2]]],
            'items_count' => 1,
            'version' => 1,
        ], $this->headers('draft-save-c'))
            ->assertStatus(200)
            ->assertJsonMissingPath('is_idempotent_replay')
            ->assertJsonPath('draft.version', 2);
        $this->assertSame(2, DocumentDraft::find('cart-1')->version);
    }

    public function test_a_retried_discard_discards_once(): void
    {
        $this->save('draft-open-c', 'cart-drop')->assertStatus(201);
        $version = DocumentDraft::find('cart-drop')->version;

        $this->deleteJson('/api/drafts/cart-drop', [], $this->headers('draft-drop-a'))
            ->assertStatus(200)
            ->assertJsonPath('success', true);
        $this->assertSame(DocumentDraft::DISCARDED, DocumentDraft::find('cart-drop')->status);
        $discardedVersion = DocumentDraft::find('cart-drop')->version;

        // A lost answer to a discard tempts the till to try again; the second
        // attempt must not spend another version on a cart already thrown away.
        $this->deleteJson('/api/drafts/cart-drop', [], $this->headers('draft-drop-a'))
            ->assertStatus(200)
            ->assertJsonPath('is_idempotent_replay', true);
        $this->assertSame($discardedVersion, DocumentDraft::find('cart-drop')->version);
        $this->assertSame($version + 1, $discardedVersion);
    }

    public function test_a_stale_autosave_is_refused_and_may_ask_what_it_did(): void
    {
        $this->save('draft-save-d')->assertStatus(201);

        DocumentDraft::find('cart-1')->fill(['version' => 9])->save();

        $this->putJson('/api/drafts/cart-1', [
            'cart_payload' => ['lines' => []],
            'version' => 1,
        ], $this->headers('draft-save-e'))
            ->assertStatus(409)
            ->assertJsonPath('code', 'DRAFT_VERSION_STALE')
            ->assertJsonPath('draft.version', 9);

        // Asking about the key says the cart never moved, so the till adopts
        // version 9 and re-sends the same command rather than losing the keystrokes.
        $this->getJson('/api/writes/draft-save-e', ['X-Device-Token' => $this->token])
            ->assertStatus(200)
            ->assertJsonPath('status', 'not_saved');

        $this->putJson('/api/drafts/cart-1', [
            'cart_payload' => ['lines' => [['sku' => 'A', 'qty' => 3]]],
            'version' => 9,
        ], $this->headers('draft-save-e'))
            ->assertStatus(200)
            ->assertJsonPath('draft.version', 10);
    }
}
