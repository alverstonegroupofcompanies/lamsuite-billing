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

    public function test_purchase_persists_unit_names_and_reconciles_stock_on_edit(): void
    {
        $createRes = $this->postJson('/api/purchases', [
            'store_id' => $this->pharmacy->id,
            'supplier_id' => $this->supplier->id,
            'supplier_name' => $this->supplier->name,
            'invoice_number' => 'SUP-UNIT-1',
            'invoice_date' => '2026-12-09',
            'lines' => [
                [
                    'product_id' => $this->tablets->id,
                    'product_name' => $this->tablets->name,
                    'batch_no' => 'B-BOX',
                    'expiry_date' => '2028-09-01',
                    'pack_qty' => 2,
                    'units_per_pack' => 10,
                    'unit_name' => 'STRIP',
                    'sub_unit_name' => 'TABLET',
                    'scheme_rule' => '10+1',
                    'mrp_includes_tax' => true,
                    'batch_barcode' => 'BAT-890001',
                    'purchase_rate' => 50,
                    'mrp' => 100,
                    'selling_rate' => 90,
                    'gst_percent' => 12,
                ],
            ],
        ]);
        $createRes->assertCreated();
        $purchaseId = $createRes->json('purchase.id');

        $batch = ProductBatch::where('product_id', $this->tablets->id)->where('batch_no', 'B-BOX')->firstOrFail();
        $this->assertEquals(20.0, (float) $batch->stock_qty);
        $this->assertSame('10+1', $batch->scheme_rule);
        $this->assertSame('BAT-890001', $batch->barcode);
        $this->assertSame($this->supplier->name, $batch->supplier_name);
        $this->assertSame('SUP-UNIT-1', $batch->supplier_invoice_no);

        // Edit posted purchase: change unit_name to BOX and units_per_pack to 20
        $editRes = $this->putJson("/api/purchases/{$purchaseId}", [
            'store_id' => $this->pharmacy->id,
            'lines' => [
                [
                    'product_id' => $this->tablets->id,
                    'product_name' => $this->tablets->name,
                    'batch_no' => 'B-BOX',
                    'expiry_date' => '2028-09-01',
                    'pack_qty' => 2,
                    'units_per_pack' => 20,
                    'unit_name' => 'BOX',
                    'sub_unit_name' => 'TABLET',
                    'purchase_rate' => 100,
                    'mrp' => 200,
                    'selling_rate' => 180,
                    'gst_percent' => 12,
                ],
            ],
        ]);
        $editRes->assertOk();

        $showRes = $this->getJson("/api/purchases/{$purchaseId}");
        $showRes->assertOk();
        $this->assertSame('BOX', $showRes->json('data.items.0.unit_name'));
        $this->assertSame(20, (int) $showRes->json('data.items.0.units_per_pack'));
        $this->assertSame(20, (int) $batch->fresh()->units_per_pack);
        $this->assertEquals(40.0, (float) $batch->fresh()->stock_qty);
        $this->assertEquals(40.0, (float) $this->tablets->fresh()->current_stock);
    }

    public function test_batch_status_blocks_billing_and_audits_reason(): void
    {
        $batch = ProductBatch::create([
            'store_id' => $this->pharmacy->id,
            'product_id' => $this->tablets->id,
            'batch_no' => 'B-BLK',
            'expiry_date' => '2028-08-01',
            'stock_qty' => 30,
            'mrp' => 100,
            'purchase_rate' => 60,
            'selling_rate' => 90,
            'units_per_pack' => 10,
            'status' => 'active',
        ]);

        // Status change without reason is rejected
        $missingReason = $this->putJson("/api/products/{$this->tablets->id}/batches/{$batch->id}", [
            'store_id' => $this->pharmacy->id,
            'status' => 'quarantined',
        ]);
        $missingReason->assertStatus(422);

        // Status change with reason succeeds and writes audit entry
        $withReason = $this->putJson("/api/products/{$this->tablets->id}/batches/{$batch->id}", [
            'store_id' => $this->pharmacy->id,
            'status' => 'quarantined',
            'status_reason' => 'Damaged seal inspection',
        ]);
        $withReason->assertOk();
        $this->assertSame('quarantined', $batch->fresh()->status);
        $this->assertDatabaseHas('audit_logs', [
            'action' => 'batch_status_changed',
            'entity_type' => 'ProductBatch',
            'entity_id' => (string) $batch->id,
        ]);

        // Billing quarantined batch is refused
        $invRes = $this->postJson('/api/invoices', [
            'store_id' => $this->pharmacy->id,
            'counter_code' => $this->counter->counter_code,
            'invoice_number' => 'INV-BLK-1',
            'invoice_date' => '2026-12-09',
            'payment_mode' => 'Cash',
            'paid_amount' => 90,
            'items' => [
                [
                    'product_id' => $this->tablets->id,
                    'batch_id' => $batch->id,
                    'batch_no' => 'B-BLK',
                    'qty' => 1,
                    'loose_qty' => 0,
                    'unit_price' => 90,
                    'mrp' => 100,
                    'gst_percent' => 12,
                ],
            ],
        ]);
        $invRes->assertStatus(422);
    }

    public function test_duplicate_barcode_is_rejected_and_attach_resolves(): void
    {
        $other = Product::create([
            'store_id' => $this->pharmacy->id,
            'name' => 'Amoxicillin 500',
            'barcode' => '8909998887771',
            'hsn_sac_code' => '30049099',
            'mrp' => 120,
            'sel_rate' => 110,
            'gst_percent' => 12,
            'units_per_pack' => 10,
            'is_active' => true,
        ]);

        $dup = $this->postJson("/api/products/{$this->tablets->id}/barcodes", [
            'store_id' => $this->pharmacy->id,
            'barcode' => '8909998887771',
            'unit_name' => 'BOX',
        ]);
        $dup->assertStatus(422);

        $attach = $this->postJson("/api/products/{$this->tablets->id}/barcodes", [
            'store_id' => $this->pharmacy->id,
            'barcode' => '8901112223334',
            'unit_name' => 'BOX',
        ]);
        $attach->assertOk();

        $resolve = $this->getJson('/api/till/barcodes/resolve?code=8901112223334');
        $resolve->assertOk();
        $this->assertTrue($resolve->json('found'));
        $this->assertSame('BOX', $resolve->json('unit_name'));
        $this->assertSame($this->tablets->id, $resolve->json('product.id'));
    }

    public function test_batch_edit_saves_expiry_and_number_but_not_over_a_used_one(): void
    {
        $batch = $this->tablets->batches()->create([
            'store_id' => $this->tablets->store_id,
            'batch_no' => 'EXP1',
            'expiry_date' => '2028-01-31',
            'stock_qty' => 10,
        ]);
        $this->tablets->batches()->create([
            'store_id' => $this->tablets->store_id,
            'batch_no' => 'TAKEN',
            'expiry_date' => '2028-01-31',
            'stock_qty' => 10,
        ]);
        $url = "/api/products/{$this->tablets->id}/batches/{$batch->id}";

        $this->putJson($url, ['batch_no' => 'EXP2', 'expiry_date' => '2029-03-31', 'mfg_date' => '2026-04-01'])
            ->assertOk()
            ->assertJsonPath('batch_no', 'EXP2')
            ->assertJsonPath('expiry_date', '2029-03-31');
        $this->assertSame('2026-04-01', $batch->fresh()->mfg_date->format('Y-m-d'));

        $this->putJson($url, ['batch_no' => 'TAKEN'])->assertStatus(422);
    }
}
