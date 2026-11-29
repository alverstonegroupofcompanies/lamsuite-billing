<?php

namespace Tests\Feature\Sync;

use App\Models\Party;
use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-108 / T4.3: every pushed item gets exactly one verdict word —
 * accepted, duplicate, rejected or conflict — and a reason the counter can show.
 */
class PushVerdictTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Verdict Store',
            'code' => 'VERDICT-01',
            'is_active' => true,
        ]);
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    private function push(string $key, array $body)
    {
        return $this->withHeader('X-Idempotency-Key', $key)->postJson('/api/sync/push', $body);
    }

    private function productPayload(string $externalId = 'ext-v-1'): array
    {
        return [
            'entity_type' => 'product',
            'action' => 'create',
            'entity_id' => $externalId,
            'payload' => ['external_id' => $externalId, 'name' => 'Verdict Tonic', 'mrp' => 30, 'sel_rate' => 28],
        ];
    }

    public function test_accepted_carries_the_server_version(): void
    {
        $res = $this->push('v-accepted', $this->productPayload());

        $res->assertStatus(200);
        $this->assertSame('accepted', $res->json('verdict.status'));
        $this->assertSame(1, $res->json('verdict.server_version'));
        $this->assertSame('ext-v-1', $res->json('verdict.entity_id'));
    }

    public function test_the_same_item_under_a_new_key_is_duplicate_and_names_the_survivor(): void
    {
        $this->push('v-first', $this->productPayload())->assertStatus(200);

        $res = $this->push('v-second', $this->productPayload());

        $res->assertStatus(200);
        $this->assertSame('duplicate', $res->json('verdict.status'));
        $this->assertSame(1, $res->json('verdict.duplicate_of.id'));
        $this->assertSame(1, Product::count());
    }

    public function test_a_refused_item_is_rejected_with_a_reason(): void
    {
        $party = Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'Payment Customer',
            'is_active' => true,
        ]);

        $res = $this->push('v-rejected', [
            'entity_type' => 'payment',
            'action' => 'create',
            'entity_id' => 'pay-v-1',
            'payload' => [
                'id' => 'pay-v-1',
                'idempotency_key' => 'pay-v-1',
                'customer_id' => $party->id,
                'amount' => 0,
                'payment_mode' => 'Cash',
            ],
        ]);

        $res->assertStatus(200);
        $this->assertSame('rejected', $res->json('verdict.status'));
        $this->assertSame('invalid', $res->json('verdict.reason'));
        $this->assertStringContainsString('greater than zero', (string) $res->json('verdict.message'));
    }

    public function test_a_both_sides_edit_is_a_conflict_with_the_field_diff(): void
    {
        $product = Product::create([
            'store_id' => $this->store->id,
            'external_id' => 'ext-v-conflict',
            'name' => 'Conflict Cream',
            'mrp' => 40,
            'sel_rate' => 36,
        ]);
        $product->sel_rate = 38;
        $product->save();

        $res = $this->push('v-conflict', [
            'entity_type' => 'product',
            'action' => 'update',
            'entity_id' => 'ext-v-conflict',
            'base_version' => 1,
            'payload' => [
                'external_id' => 'ext-v-conflict',
                'name' => 'Conflict Cream',
                'mrp' => 40,
                'sel_rate' => 30,
                'changed_fields' => ['sel_rate'],
            ],
        ]);

        $res->assertStatus(200);
        $this->assertSame('conflict', $res->json('verdict.status'));
        $this->assertSame(30, $res->json('verdict.diff.sel_rate.local'));
        $this->assertSame(38, $res->json('verdict.diff.sel_rate.server'));
    }

    public function test_the_vocabulary_never_leaves_these_four_words(): void
    {
        $statuses = [
            $this->push('v-word-1', $this->productPayload('ext-w-1'))->json('verdict.status'),
            $this->push('v-word-2', $this->productPayload('ext-w-1'))->json('verdict.status'),
        ];

        foreach ($statuses as $status) {
            $this->assertContains($status, ['accepted', 'duplicate', 'rejected', 'conflict']);
        }
    }
}