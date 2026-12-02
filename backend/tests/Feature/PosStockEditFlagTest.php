<?php

namespace Tests\Feature;

use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * The Alt+E product editor used to let any cashier rewrite a batch's on-hand stock.
 * That is now a store switch, and — unlike the switches that were already open — a
 * store that never touched it must be closed. These tests pin both halves of that:
 * the default the server answers with, and the copy the till caches.
 */
class PosStockEditFlagTest extends TestCase
{
    use RefreshDatabase;

    private function store(array $flags = null): Store
    {
        return Store::create([
            'name' => 'Counter Stock Pharmacy',
            'code' => 'CSP-01',
            'store_type' => 'pharmacy',
            'state_code' => '29',
            'gstin' => '29AAAAA0000A1Z5',
            'invoice_prefix' => 'INV-KA',
            'is_active' => true,
            'version' => 1,
            'feature_flags' => $flags,
        ]);
    }

    public function test_a_store_that_never_touched_the_switch_is_closed(): void
    {
        $store = $this->store();

        $this->assertFalse($store->featureFlag('allow_pos_stock_edit'));
        $this->assertFalse($store->featureFlags()['allow_pos_stock_edit']);
    }

    public function test_the_till_settings_document_carries_the_closed_default(): void
    {
        $this->actAsClaimedCounterOfRequestedStore();
        $store = $this->store();

        $this->withHeader('X-Store-Id', $store->id)
            ->getJson('/api/settings')
            ->assertOk()
            ->assertJsonPath('feature_flags.allow_pos_stock_edit', false);
    }

    public function test_the_till_settings_document_carries_a_store_that_opened_it(): void
    {
        $this->actAsClaimedCounterOfRequestedStore();
        $store = $this->store(['allow_pos_stock_edit' => true]);

        $this->withHeader('X-Store-Id', $store->id)
            ->getJson('/api/settings')
            ->assertOk()
            ->assertJsonPath('feature_flags.allow_pos_stock_edit', true);
    }

    public function test_a_saved_switch_survives_being_merged_with_the_defaults(): void
    {
        $store = $this->store(['allow_pos_stock_edit' => '1']);

        // The panel posts the whole merged map back, so a truthy string has to read as
        // open rather than being judged by array_key_exists alone.
        $this->assertTrue($store->featureFlag('allow_pos_stock_edit'));
    }
}
