<?php

namespace Tests\Feature\Constitution;

use App\Models\ChangeLog;
use App\Models\MasterLookup;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Salesperson;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * P-SYNC-DELTA R4/R5: a tombstone is an opaque id, never the deleted row; and
 * no change payload may carry a credential (PIN hash, password, token).
 */
class TombstonePayloadScanTest extends TestCase
{
    use RefreshDatabase;

    public function test_every_delete_is_a_payload_free_tombstone(): void
    {
        $store = Store::create(['name' => 'Scan Store', 'code' => 'SCAN', 'state_code' => '32', 'is_active' => true, 'version' => 1]);

        $product = Product::create([
            'store_id' => $store->id, 'name' => 'Tombstone Me', 'barcode' => 'T-1',
            'hsn_sac_code' => '3004', 'mrp' => 10, 'sel_rate' => 9, 'gst_percent' => 12,
        ]);
        $batch = ProductBatch::create([
            'store_id' => $store->id, 'product_id' => $product->id, 'batch_no' => 'TB-1',
            'expiry_date' => '2028-05-01', 'stock_qty' => 1, 'mrp' => 10, 'selling_rate' => 9,
        ]);
        $party = Party::create(['store_id' => $store->id, 'type' => 'customer', 'name' => 'Delete Me']);
        $lookup = MasterLookup::create(['store_id' => $store->id, 'type' => 'group', 'name' => 'Delete Lookup']);

        $batch->delete();
        $party->delete();
        $lookup->delete();
        $product->delete();

        $tombstones = ChangeLog::where('op', 'deleted')->get();

        $this->assertCount(4, $tombstones);
        foreach ($tombstones as $tombstone) {
            $this->assertNull($tombstone->payload, "{$tombstone->entity_type} tombstone carried a payload.");
        }
    }

    public function test_no_change_payload_carries_a_credential(): void
    {
        $store = Store::create(['name' => 'Secret Store', 'code' => 'SEC', 'state_code' => '32', 'is_active' => true, 'version' => 1]);

        Salesperson::create([
            'store_id' => $store->id,
            'name' => 'Asha Menon',
            'code' => 'SP-1',
            'pin' => '739184',
        ]);

        foreach (ChangeLog::all() as $row) {
            $encoded = json_encode($row->payload ?? []);
            $this->assertStringNotContainsString('pin_hash', $encoded, 'A change payload leaked a PIN hash.');
            $this->assertStringNotContainsString('password', $encoded, 'A change payload leaked a password.');
            $this->assertStringNotContainsString('token', $encoded, 'A change payload leaked a token.');
        }
    }
}