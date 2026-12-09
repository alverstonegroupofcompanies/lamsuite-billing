<?php

namespace Tests\Feature;

use App\Models\Counter;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class BatchPackSizeTest extends TestCase
{
    use RefreshDatabase;

    private Store $pharmacy;
    private Counter $counter;
    private Party $supplier;
    private Product $tablets;
    private User $owner;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->pharmacy = Store::create([
            'name' => 'Batch Pack Pharmacy',
            'code' => 'BPP01',
            'store_type' => 'pharmacy',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->counter = Counter::create([
            'store_id' => $this->pharmacy->id,
            'counter_code' => 'C01',
            'counter_name' => 'Main Desk',
            'location_name' => 'Main Desk',
            'is_active' => true,
        ]);

        $this->owner = User::create([
            'name' => 'Batch Pack Owner',
            'email' => 'owner@batchpack.in',
            'password' => bcrypt('secret-pass'),
            'role' => 'store_owner',
            'store_id' => $this->pharmacy->id,
        ]);

        Sanctum::actingAs($this->owner);

        $this->supplier = Party::create([
            'store_id' => $this->pharmacy->id,
            'name' => 'Pharma Supplier',
            'type' => 'supplier',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->tablets = Product::create([
            'store_id' => $this->pharmacy->id,
            'name' => 'Paracetamol 500mg',
            'hsn_sac_code' => '30049099',
            'mrp' => 100,
            'sel_rate' => 90,
            'ptr' => 60,
            'gst_percent' => 12,
            'units_per_pack' => 10,
            'unit_name' => 'STRIP',
            'sub_unit_name' => 'TABLET',
            'is_active' => true,
        ]);
    }

    public function test_purchases_store_batch_specific_units_per_pack_without_overwriting_product(): void
    {
        $res1 = $this->postJson('/api/purchases', [
            'store_id' => $this->pharmacy->id,
            'supplier_id' => $this->supplier->id,
            'supplier_name' => $this->supplier->name,
            'invoice_number' => 'SUP-101',
            'invoice_date' => '2026-12-09',
            'lines' => [
                [
                    'product_id' => $this->tablets->id,
                    'product_name' => $this->tablets->name,
                    'batch_no' => 'B-10',
                    'expiry_date' => '2028-05-01',
                    'pack_qty' => 2,
                    'units_per_pack' => 10,
                    'purchase_rate' => 50,
                    'mrp' => 100,
                    'selling_rate' => 90,
                    'gst_percent' => 12,
                ],
            ],
        ]);
        $res1->assertCreated();

        $res2 = $this->postJson('/api/purchases', [
            'store_id' => $this->pharmacy->id,
            'supplier_id' => $this->supplier->id,
            'supplier_name' => $this->supplier->name,
            'invoice_number' => 'SUP-102',
            'invoice_date' => '2026-12-09',
            'lines' => [
                [
                    'product_id' => $this->tablets->id,
                    'product_name' => $this->tablets->name,
                    'batch_no' => 'B-15',
                    'expiry_date' => '2028-06-01',
                    'pack_qty' => 2,
                    'units_per_pack' => 15,
                    'purchase_rate' => 75,
                    'mrp' => 150,
                    'selling_rate' => 135,
                    'gst_percent' => 12,
                ],
            ],
        ]);
        $res2->assertCreated();

        $batch10 = ProductBatch::where('product_id', $this->tablets->id)->where('batch_no', 'B-10')->first();
        $batch15 = ProductBatch::where('product_id', $this->tablets->id)->where('batch_no', 'B-15')->first();

        $this->assertNotNull($batch10);
        $this->assertNotNull($batch15);
        $this->assertSame(10, (int) $batch10->units_per_pack);
        $this->assertEquals(20.0, (float) $batch10->stock_qty);
        $this->assertSame(15, (int) $batch15->units_per_pack);
        $this->assertEquals(30.0, (float) $batch15->stock_qty);

        // Product default remains 10
        $this->assertSame(10, (int) $this->tablets->fresh()->units_per_pack);

        // Billing 1 pack of B-15 without explicit units_per_pack deducts 15 base units
        $invRes = $this->postJson('/api/invoices', [
            'store_id' => $this->pharmacy->id,
            'counter_code' => $this->counter->counter_code,
            'invoice_number' => 'INV-B15-1',
            'invoice_date' => '2026-12-09',
            'payment_mode' => 'Cash',
            'paid_amount' => 135,
            'items' => [
                [
                    'product_id' => $this->tablets->id,
                    'batch_id' => $batch15->id,
                    'batch_no' => 'B-15',
                    'qty' => 1,
                    'loose_qty' => 0,
                    'unit_price' => 135,
                    'mrp' => 150,
                    'gst_percent' => 12,
                ],
            ],
        ]);
        $invRes->assertCreated();

        $this->assertEquals(15.0, (float) $batch15->fresh()->stock_qty);
    }

    public function test_till_can_update_batch_units_per_pack(): void
    {
        $batch = ProductBatch::create([
            'store_id' => $this->pharmacy->id,
            'product_id' => $this->tablets->id,
            'batch_no' => 'B-UPD',
            'expiry_date' => '2028-08-01',
            'stock_qty' => 30,
            'mrp' => 120,
            'purchase_rate' => 80,
            'selling_rate' => 110,
            'units_per_pack' => 10,
        ]);

        $res = $this->putJson("/api/products/{$this->tablets->id}/batches/{$batch->id}", [
            'store_id' => $this->pharmacy->id,
            'units_per_pack' => 15,
        ]);
        $res->assertOk();
        $this->assertSame(15, (int) $batch->fresh()->units_per_pack);
    }
}
