<?php

namespace Tests\Feature;

use App\Models\Counter;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * What a counter may write on its Masters screen: five switches, all on until the
 * owner turns one off. And the names-only product import that feeds those screens.
 */
class CounterMasterPermissionsTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private User $owner;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create(['name' => 'Perm Store', 'code' => 'PERM1', 'state_code' => '32', 'is_active' => true]);
        $this->owner = User::create([
            'name' => 'Owner',
            'email' => 'perm-owner@test.in',
            'password' => bcrypt('password123'),
            'role' => 'super_admin',
            'store_id' => $this->store->id,
        ]);
    }

    /** @return array{0: Counter, 1: array<string,string>} */
    private function till(?array $profile = null): array
    {
        $token = 'perm-token-'.uniqid();
        $counter = Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'C01 Counter',
            'device_token_hash' => hash('sha256', $token),
            'status' => 'active',
            'permission_profile' => $profile,
        ]);

        return [$counter, ['X-Device-Token' => $token]];
    }

    private function productWithBatch(): array
    {
        $product = Product::create([
            'store_id' => $this->store->id, 'name' => 'Dolo 650', 'barcode' => 'D650',
            'mrp' => 30, 'sel_rate' => 28, 'gst_percent' => 5,
        ]);
        $batch = ProductBatch::create([
            'store_id' => $this->store->id, 'product_id' => $product->id, 'batch_no' => 'B1',
            'expiry_date' => '2029-01-31', 'stock_qty' => 5, 'mrp' => 30,
        ]);

        return [$product, $batch];
    }

    public function test_a_counter_edits_a_batch_by_default(): void
    {
        [$product, $batch] = $this->productWithBatch();
        [, $headers] = $this->till();

        $this->putJson("/api/products/{$product->id}/batches/{$batch->id}", ['mrp' => 32], $headers)->assertOk();
    }

    public function test_each_switch_refuses_only_its_own_write(): void
    {
        [$product, $batch] = $this->productWithBatch();
        [, $headers] = $this->till(['masters' => ['edit_batch' => false, 'delete_product' => false]]);

        $this->putJson("/api/products/{$product->id}/batches/{$batch->id}", ['mrp' => 32], $headers)
            ->assertStatus(403)->assertJsonPath('action', 'catalog.edit_batch');
        $this->deleteJson("/api/products/{$product->id}", [], $headers)
            ->assertStatus(403)->assertJsonPath('action', 'catalog.delete_product');
        $this->putJson("/api/products/{$product->id}", ['mrp' => 31], $headers)->assertOk();
    }

    private function import(array $names, bool $preview = false): \Illuminate\Testing\TestResponse
    {
        return $this->actingAs($this->owner, 'sanctum')->postJson('/api/admin/masters/import', [
            'store_id' => $this->store->id,
            'type' => 'products',
            'names_only' => true,
            'gst_percent' => 0,
            'hsn_sac_code' => '30049099',
            'preview_only' => $preview,
            'rows' => array_map(fn ($name) => ['name' => $name], $names),
        ]);
    }

    public function test_names_alone_become_products_with_temporary_barcodes(): void
    {
        $this->import(['Dolo 650', 'Syrup, 100ml', ' dolo  650 '])
            ->assertOk()->assertJsonPath('imported_count', 2);

        $this->assertSame(
            ['MED00001', 'MED00002'],
            Product::where('store_id', $this->store->id)->orderBy('id')->pluck('barcode')->all()
        );
        $this->assertSame(0.0, (float) Product::where('name', 'Syrup, 100ml')->value('gst_percent'));

        // Sent again with one new name: the old ones are skipped and numbering carries on.
        $this->import(['DOLO 650', 'Crocin'], true)->assertJsonPath('valid_count', 1);
        $this->import(['DOLO 650', 'Crocin'])->assertJsonPath('imported_count', 1);
        $this->assertSame('MED00003', Product::where('name', 'Crocin')->value('barcode'));
    }
}
