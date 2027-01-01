<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * The store's default margin: what batch screens cost a purchase rate from.
 */
class DefaultMarginSettingTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Margin Store',
            'code' => 'MRG-01',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->actingAs(User::create([
            'name' => 'Owner',
            'email' => 'owner@margin.test',
            'password' => bcrypt('password123'),
            'role' => 'super_admin',
            'store_id' => $this->store->id,
        ]), 'sanctum');
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    public function test_it_is_off_until_saved_and_reaches_the_batch_list(): void
    {
        $this->getJson('/api/admin/settings')->assertOk()->assertJsonPath('default_margin_percent', 0);

        $this->postJson('/api/admin/settings', ['default_margin_percent' => '22.5'])
            ->assertOk()
            ->assertJsonPath('settings.default_margin_percent', 22.5);

        $product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Paracetamol 500mg',
            'mrp' => 120,
            'sel_rate' => 100,
            'gst_percent' => 12,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);
        ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $product->id,
            'batch_no' => 'M1',
            'expiry_date' => '2029-12-31',
            'stock_qty' => 1,
            'mrp' => 120,
            'selling_rate' => 100,
        ]);

        $reply = $this->getJson('/api/admin/batches')->assertOk();
        $reply->assertJsonPath('default_margin_percent', 22.5)->assertJsonPath('total', 1);
        $this->assertEquals(12, $reply->json('data.0.product.gst_percent'));

        $this->postJson('/api/admin/settings', ['default_margin_percent' => 0])
            ->assertOk()
            ->assertJsonPath('settings.default_margin_percent', 0);
    }

    public function test_a_margin_of_a_hundred_or_below_zero_is_refused(): void
    {
        foreach ([100, -1, 'half'] as $bad) {
            $this->postJson('/api/admin/settings', ['default_margin_percent' => $bad])
                ->assertStatus(422)
                ->assertJsonPath('error', 'DEFAULT_MARGIN_OUT_OF_BOUNDS');
        }
    }
}
