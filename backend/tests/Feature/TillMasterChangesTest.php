<?php

namespace Tests\Feature;

use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\MasterLookup;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/** What a till holding its own copy of the masters is told has changed. */
class TillMasterChangesTest extends TestCase
{
    use RefreshDatabase;

    private Store $storeA;
    private Store $storeB;
    private string $token;

    protected function setUp(): void
    {
        parent::setUp();

        $this->storeB = Store::create(['name' => 'Store B', 'code' => 'STB', 'state_code' => '29', 'is_active' => true]);
        $this->storeA = Store::create(['name' => 'Store A', 'code' => 'STA', 'state_code' => '32', 'is_active' => true]);

        $counter = Counter::create(['store_id' => $this->storeA->id, 'counter_code' => 'C01', 'counter_name' => 'A Front']);
        $issued = ActivationKey::generateForCounter($counter);
        $this->token = $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'],
            'device_uuid' => 'changes-probe-device',
        ])->assertOk()->json('device_token');
    }

    private function changes(array $query = [])
    {
        return $this->getJson('/api/till/masters/changes?' . http_build_query($query), ['X-Device-Token' => $this->token])
            ->assertOk();
    }

    private function product(Store $store, string $name): Product
    {
        return Product::create([
            'store_id' => $store->id, 'barcode' => "BC-{$store->id}-{$name}", 'name' => $name,
            'mrp' => 100, 'sel_rate' => 90, 'gst_percent' => 12, 'units_per_pack' => 10, 'is_active' => true,
        ]);
    }

    private function batch(Product $product, float $stock): ProductBatch
    {
        return ProductBatch::create([
            'store_id' => $product->store_id, 'product_id' => $product->id, 'batch_no' => 'B1',
            'stock_qty' => $stock, 'mrp' => 100, 'selling_rate' => 90,
        ]);
    }

    public function test_the_first_ask_answers_a_cursor_and_counts_and_no_rows(): void
    {
        $this->product($this->storeA, 'Dolo');
        $this->product($this->storeB, 'Other');

        $answer = $this->changes();

        $answer->assertJsonPath('counts.product', 1)->assertJsonPath('full', false);
        $this->assertGreaterThan(0, $answer->json('cursor'));
        $this->assertNull($answer->json('products'));
    }

    public function test_only_rows_changed_since_the_cursor_come_back_and_only_this_stores(): void
    {
        $this->travel(-1)->hours();
        $this->product($this->storeA, 'Untouched');
        $edited = $this->product($this->storeA, 'Edited');
        $this->travelBack();

        $since = $this->changes()->json('cursor') - 60;
        $edited->update(['sel_rate' => 95]);
        $this->product($this->storeB, 'Other');
        Party::create(['store_id' => $this->storeA->id, 'type' => 'customer', 'name' => 'Asha']);

        $answer = $this->changes(['since' => $since]);

        $this->assertSame(['Edited'], array_column($answer->json('products'), 'name'));
        $this->assertSame(['Asha'], array_column($answer->json('parties'), 'name'));
        $this->assertSame([], $answer->json('batches'));
    }

    public function test_a_batch_moving_brings_its_product_with_the_new_in_stock_count(): void
    {
        $this->travel(-1)->hours();
        $batch = $this->batch($this->product($this->storeA, 'Dolo'), 5);
        $this->travelBack();

        $since = $this->changes()->json('cursor') - 60;
        $batch->update(['stock_qty' => 0]);

        $answer = $this->changes(['since' => $since]);

        $this->assertSame([$batch->id], array_column($answer->json('batches'), 'id'));
        $this->assertSame(0, $answer->json('products.0.batches_in_stock'));
    }

    public function test_a_deleted_row_shows_in_the_count_and_the_id_list(): void
    {
        $kept = $this->product($this->storeA, 'Kept');
        $gone = $this->product($this->storeA, 'Gone');
        // A query delete fires no model event, which is why ids are asked for.
        Product::whereKey($gone->id)->delete();

        $answer = $this->changes(['ids' => 'product']);

        $answer->assertJsonPath('counts.product', 1)->assertJsonPath('ids.product', [$kept->id]);
    }

    public function test_a_cursor_from_the_future_asks_for_everything_again(): void
    {
        $this->changes(['since' => now()->addDay()->getTimestamp()])->assertJsonPath('full', true);
    }

    public function test_a_batch_page_searches_the_middle_of_a_number_and_names_its_product(): void
    {
        $this->batch($this->product($this->storeA, 'Dolo'), 5)->update(['batch_no' => 'AB-123-Z']);

        $this->getJson('/api/till/masters/batches?q=123&match=contains&names=1', ['X-Device-Token' => $this->token])
            ->assertOk()
            ->assertJsonPath('total_count', 1)
            ->assertJsonPath('batches.0.product_name', 'Dolo');
    }

    public function test_the_lookups_mark_moves_when_a_unit_is_added(): void
    {
        $before = $this->changes()->json('lookups_version');
        MasterLookup::create(['store_id' => $this->storeA->id, 'type' => 'unit', 'name' => 'Crate', 'code' => 'CRT', 'is_active' => true]);

        $this->assertNotSame($before, $this->changes()->json('lookups_version'));
    }
}
