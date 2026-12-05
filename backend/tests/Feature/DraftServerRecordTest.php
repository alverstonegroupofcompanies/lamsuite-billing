<?php

namespace Tests\Feature;

use App\Models\DocumentDraft;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * ONL-003 / R8 — a draft is a server record under a temporary id: it survives a
 * crash, it never holds a number, and an autosave written against an older copy
 * is refused with the newer cart.
 */
class DraftServerRecordTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    private array $cart = [
        'customer_id' => 'cust_walkin',
        'lines' => [
            ['product_id' => 'prd_001', 'batch_id' => 'bat_001', 'qty' => 3, 'unit_price' => 50],
        ],
        'discount' => 0,
    ];

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Draft Store',
            'code' => 'DRF-01',
            'is_active' => true,
        ]);
    }

    private function save(string $id = 'draft-1', array $overrides = [])
    {
        return $this->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->putJson("/api/drafts/{$id}", array_merge([
                'cart_payload' => $this->cart,
                'items_count' => 1,
                'grand_total' => 177.00,
                'customer_name' => 'Walk-in Customer',
            ], $overrides));
    }

    public function test_a_draft_round_trips_whole_with_a_version(): void
    {
        $saved = $this->save()->assertStatus(201)->assertJsonPath('draft.version', 1);
        $this->assertEquals($this->cart, $saved->json('draft.cart_payload'));

        $read = $this->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->getJson('/api/drafts/draft-1')
            ->assertOk();

        $this->assertEquals($this->cart, $read->json('draft.cart_payload'));
        $this->assertSame(1, $read->json('draft.version'));

        $this->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->getJson('/api/drafts')
            ->assertOk()
            ->assertJsonCount(1, 'drafts');
    }

    public function test_a_crash_is_recoverable_because_the_last_save_is_the_server_copy(): void
    {
        $this->save()->assertStatus(201);

        // A fresh till boot asks for its open drafts and finds the cart exactly
        // as the autosave left it.
        $listed = $this->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->getJson('/api/drafts')
            ->assertOk()
            ->json('drafts');

        $this->assertCount(1, $listed);
        $this->assertEquals($this->cart, $listed[0]['cart_payload']);
        $this->assertSame('open', $listed[0]['status']);
    }

    public function test_an_autosave_written_against_an_older_copy_is_refused_with_the_newer_one(): void
    {
        $this->save()->assertStatus(201);

        $second = $this->save('draft-1', [
            'version' => 1,
            'cart_payload' => ['lines' => [['product_id' => 'prd_001', 'qty' => 4]]],
        ])->assertOk()->assertJsonPath('draft.version', 2);

        $this->assertSame(4, $second->json('draft.cart_payload.lines.0.qty'));

        $stale = $this->save('draft-1', [
            'version' => 1,
            'cart_payload' => ['lines' => [['product_id' => 'prd_001', 'qty' => 9]]],
        ])->assertStatus(409)->assertJsonPath('code', 'DRAFT_VERSION_STALE');

        $this->assertSame(4, $stale->json('draft.cart_payload.lines.0.qty'), 'the newer cart wins');
        $this->assertSame(2, DocumentDraft::find('draft-1')->version);
    }

    public function test_a_draft_never_consumes_a_document_number(): void
    {
        $this->save()->assertStatus(201);

        $this->assertSame(0, DB::table('document_numbers')->count());
        $this->assertSame(0, DB::table('document_sequences')->count());
    }

    public function test_drafts_do_not_cross_stores(): void
    {
        $this->save()->assertStatus(201);

        $other = Store::create(['name' => 'Other Draft Store', 'code' => 'DRF-02', 'is_active' => true]);

        $this->withHeaders(['X-Store-Id' => (string) $other->id])
            ->getJson('/api/drafts')
            ->assertOk()
            ->assertJsonCount(0, 'drafts');

        $this->withHeaders(['X-Store-Id' => (string) $other->id])
            ->getJson('/api/drafts/draft-1')
            ->assertNotFound();
    }

    public function test_the_list_is_this_counters_own_work(): void
    {
        $this->save()->assertStatus(201);

        $listedForOther = $this->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->getJson('/api/drafts?counter_code=C02')
            ->assertOk()
            ->json('drafts');

        $this->assertCount(0, $listedForOther, 'another counter does not see this cart in its list');
    }

    public function test_an_expired_draft_is_gone_from_the_list_and_says_so(): void
    {
        $this->save()->assertStatus(201);
        DocumentDraft::whereKey('draft-1')->update(['expires_at' => now()->subMinute()]);

        $this->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->getJson('/api/drafts')
            ->assertOk()
            ->assertJsonCount(0, 'drafts');

        $this->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->getJson('/api/drafts/draft-1')
            ->assertStatus(410)
            ->assertJsonPath('code', 'DRAFT_EXPIRED');
    }

    public function test_discarding_a_draft_removes_it_without_a_trace_in_numbering(): void
    {
        $this->save()->assertStatus(201);

        $this->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->deleteJson('/api/drafts/draft-1')
            ->assertOk();

        $this->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->getJson('/api/drafts')
            ->assertOk()
            ->assertJsonCount(0, 'drafts');

        $this->assertSame(0, DB::table('document_numbers')->count());
    }
}
