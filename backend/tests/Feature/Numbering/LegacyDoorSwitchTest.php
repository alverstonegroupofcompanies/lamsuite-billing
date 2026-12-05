<?php

namespace Tests\Feature\Numbering;

use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/** T0.3: the offline document doors retire with a switch, without a deploy. */
class LegacyDoorSwitchTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Legacy Store',
            'code' => 'LG-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
        ]);
    }

    public function test_a_retired_door_answers_410_with_a_stable_code(): void
    {
        config(['numbering.legacy_doors' => false]);
        $this->actAsClaimedCounterOfRequestedStore();

        $this->postJson('/api/sync/push/invoices', [], ['X-Store-Id' => $this->store->id])
            ->assertStatus(410)
            ->assertJson(['code' => 'LEGACY_DOOR_RETIRED']);
    }

    public function test_every_document_door_is_retired_together(): void
    {
        config(['numbering.legacy_doors' => false]);
        $this->actAsClaimedCounterOfRequestedStore();

        foreach (['invoices', 'purchases', 'adjustments', 'transfers', 'stock-events', 'batch'] as $door) {
            $status = $this->postJson("/api/sync/push/{$door}", [], ['X-Store-Id' => $this->store->id])->status();
            $this->assertSame(410, $status, "The {$door} legacy door should be retired.");
        }
    }

    public function test_master_push_doors_stay_open_when_documents_are_retired(): void
    {
        config(['numbering.legacy_doors' => false]);
        $this->actAsClaimedCounterOfRequestedStore();

        $status = $this->postJson('/api/sync/push/products', [], ['X-Store-Id' => $this->store->id])->status();

        $this->assertNotSame(410, $status);
    }

    public function test_the_switch_can_be_turned_back_on(): void
    {
        config(['numbering.legacy_doors' => true]);
        $this->actAsClaimedCounterOfRequestedStore();

        $status = $this->postJson('/api/sync/push/invoices', [], ['X-Store-Id' => $this->store->id])->status();

        $this->assertNotSame(410, $status);
    }
}
