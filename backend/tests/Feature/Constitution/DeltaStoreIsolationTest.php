<?php

namespace Tests\Feature\Constitution;

use App\Models\ChangeLog;
use App\Models\Party;
use App\Models\Product;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * P-SYNC-DELTA R5 (extends P-STORE-SCOPE): the change feed is tenant data. A
 * store's sequence must never carry another store's row, even when the two
 * stores hold the same barcode or the same customer name.
 */
class DeltaStoreIsolationTest extends TestCase
{
    use RefreshDatabase;

    public function test_two_stores_keep_separate_feeds(): void
    {
        $storeA = Store::create(['name' => 'Store A', 'code' => 'SA', 'state_code' => '32', 'is_active' => true, 'version' => 1]);
        $storeB = Store::create(['name' => 'Store B', 'code' => 'SB', 'state_code' => '32', 'is_active' => true, 'version' => 1]);

        $productA = Product::create([
            'store_id' => $storeA->id, 'name' => 'Shared Name', 'barcode' => 'SAME-1',
            'hsn_sac_code' => '3004', 'mrp' => 10, 'sel_rate' => 9, 'gst_percent' => 12,
        ]);
        $productB = Product::create([
            'store_id' => $storeB->id, 'name' => 'Shared Name', 'barcode' => 'SAME-1',
            'hsn_sac_code' => '3004', 'mrp' => 10, 'sel_rate' => 9, 'gst_percent' => 12,
        ]);
        $partyB = Party::create(['store_id' => $storeB->id, 'type' => 'customer', 'name' => 'Jane Doe']);

        $feedA = ChangeLog::forStore($storeA->id)->get();
        $feedB = ChangeLog::forStore($storeB->id)->get();

        $this->assertCount(1, $feedA);
        $this->assertSame((string) $productA->id, $feedA->first()->entity_id);

        $this->assertCount(2, $feedB);
        $this->assertEqualsCanonicalizing(
            [(string) $productB->id, (string) $partyB->id],
            $feedB->pluck('entity_id')->all()
        );

        foreach ($feedA as $row) {
            $this->assertSame($storeA->id, (int) $row->store_id);
        }
        foreach ($feedB as $row) {
            $this->assertSame($storeB->id, (int) $row->store_id);
        }
    }
}