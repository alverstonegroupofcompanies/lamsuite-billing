<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * "Sell loose only": the store's default and a product's own choice.
 */
class LooseOnlySellingTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Loose Store',
            'code' => 'LSE-01',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->actingAs(User::create([
            'name' => 'Owner',
            'email' => 'owner@loose.test',
            'password' => bcrypt('password123'),
            'role' => 'super_admin',
            'store_id' => $this->store->id,
        ]), 'sanctum');
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    public function test_the_store_default_is_off_until_saved(): void
    {
        $this->getJson('/api/admin/settings')->assertOk()->assertJsonPath('sell_loose_only', false);

        $this->postJson('/api/admin/settings', ['sell_loose_only' => true])
            ->assertOk()
            ->assertJsonPath('settings.sell_loose_only', true);

        $this->postJson('/api/admin/settings', ['sell_loose_only' => false])
            ->assertOk()
            ->assertJsonPath('settings.sell_loose_only', false);
    }

    public function test_a_product_keeps_its_own_choice_and_can_return_to_the_store_default(): void
    {
        $id = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Dolo 650',
            'mrp' => 30,
            'sel_rate' => 30,
            'gst_percent' => 12,
            'units_per_pack' => 15,
            'is_active' => true,
        ])->id;

        $this->assertNull(Product::find($id)->loose_only);

        foreach ([true, false, null] as $choice) {
            $this->putJson("/api/products/{$id}", ['loose_only' => $choice])->assertSuccessful();
            $this->assertSame($choice, Product::find($id)->loose_only);
        }

        // A save that does not mention it leaves the choice alone.
        Product::find($id)->update(['loose_only' => true]);
        $this->putJson("/api/products/{$id}", ['rack_location' => 'A1'])->assertSuccessful();
        $this->assertTrue(Product::find($id)->loose_only);
    }
}
