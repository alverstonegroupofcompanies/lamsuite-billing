<?php

namespace Tests\Feature\Sync;

use App\Models\ChangeLog;
use App\Models\MasterLookup;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SYNC-101 (R3, R4): the sequence is per store and monotonic; an archive is a
 * change, a delete is a payload-free tombstone, and a row that belongs to no
 * store never enters a store's feed.
 */
class ChangeFeedSafetyTest extends TestCase
{
    use RefreshDatabase;

    private Store $storeA;
    private Store $storeB;

    protected function setUp(): void
    {
        parent::setUp();

        $this->storeA = Store::create(['name' => 'Store A', 'code' => 'SA', 'state_code' => '32', 'is_active' => true, 'version' => 1]);
        $this->storeB = Store::create(['name' => 'Store B', 'code' => 'SB', 'state_code' => '32', 'is_active' => true, 'version' => 1]);
    }

    public function test_the_sequence_is_monotonic_and_gapless_per_store(): void
    {
        $product = $this->makeProduct($this->storeA, 'A-1');

        for ($i = 1; $i <= 40; $i++) {
            $product->update(['mrp' => 10 + $i]);
        }

        $seqs = ChangeLog::where('store_id', $this->storeA->id)->orderBy('seq')->pluck('seq')->map(fn ($v) => (int) $v)->all();

        $this->assertSame(range(1, count($seqs)), $seqs);
    }

    public function test_each_store_numbers_its_own_feed(): void
    {
        $this->makeProduct($this->storeA, 'A-1');
        $this->makeProduct($this->storeB, 'B-1');
        $this->makeProduct($this->storeB, 'B-2');

        $this->assertSame([1], ChangeLog::where('store_id', $this->storeA->id)->orderBy('seq')->pluck('seq')->map(fn ($v) => (int) $v)->all());
        $this->assertSame([1, 2], ChangeLog::where('store_id', $this->storeB->id)->orderBy('seq')->pluck('seq')->map(fn ($v) => (int) $v)->all());
    }

    public function test_archiving_is_a_change_with_a_payload_not_a_tombstone(): void
    {
        $product = $this->makeProduct($this->storeA, 'A-1');
        $product->update(['is_active' => false]);

        $log = ChangeLog::where('entity_type', 'product')->where('entity_id', (string) $product->id)->orderByDesc('seq')->first();

        $this->assertSame('archived', $log->op);
        $this->assertNotNull($log->payload);
        $this->assertFalse((bool) $log->payload['is_active']);
    }

    public function test_a_deleted_batch_is_tombstoned(): void
    {
        $product = $this->makeProduct($this->storeA, 'A-1');
        $batch = ProductBatch::create([
            'store_id' => $this->storeA->id,
            'product_id' => $product->id,
            'batch_no' => 'B-01',
            'expiry_date' => '2028-05-01',
            'stock_qty' => 10,
            'mrp' => 10,
            'selling_rate' => 9,
        ]);

        $batch->delete();

        $log = ChangeLog::where('entity_type', 'product_batch')->where('entity_id', (string) $batch->id)->where('op', 'deleted')->sole();
        $this->assertNull($log->payload);
        $this->assertSame(2, (int) $log->version);
    }

    public function test_a_store_less_reference_row_never_enters_a_store_feed(): void
    {
        MasterLookup::create(['store_id' => null, 'type' => 'unit', 'name' => 'Strip']);

        $this->assertSame(0, ChangeLog::where('entity_type', 'lookup')->count());
    }

    private function makeProduct(Store $store, string $barcode): Product
    {
        return Product::create([
            'store_id' => $store->id,
            'name' => 'Product ' . $barcode,
            'barcode' => $barcode,
            'hsn_sac_code' => '30049099',
            'mrp' => 10,
            'sel_rate' => 9,
            'gst_percent' => 12,
        ]);
    }
}