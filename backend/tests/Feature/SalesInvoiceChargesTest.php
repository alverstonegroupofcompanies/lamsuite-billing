<?php

namespace Tests\Feature;

use App\Models\Counter;
use App\Models\Invoice;
use App\Models\InvoiceCharge;
use App\Models\MasterLookup;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * EXP-02 on the sales side: an income ledger billed below the item table is priced by the same
 * engine the till runs (SYNC-007), stored on its own row with the per-line spread it was given,
 * and an expense ledger can never be billed as income.
 */
class SalesInvoiceChargesTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Product $product;
    private ProductBatch $batch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Charge Sales Store',
            'code' => 'CHGSALE1',
            'tax_mode' => 'exclusive',
            'gst_type' => 'regular',
            'state_code' => '32',
            'is_active' => true,
        ]);

        Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Billing Counter 01',
            'status' => 'active',
            'device_uuid' => 'uuid_charges_sale_c01',
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Charge Tablets',
            'barcode' => '890000000099',
            'current_stock' => 100,
            'mrp' => 150.00,
            'sel_rate' => 100.00,
            'gst_percent' => 12.00,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'BCH-CHG-1',
            'expiry_date' => '2027-12-31',
            'stock_qty' => 100,
            'mrp' => 150.00,
            'selling_rate' => 100.00,
        ]);
    }

    private function sell(array $charges, array $overrides = [])
    {
        return $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/invoices', array_merge([
                'counter_code' => 'C01',
                'customer_name' => 'Walk-in Customer',
                'payment_mode' => 'Cash',
                'items' => [[
                    'product_id' => $this->product->id,
                    'batch_id' => $this->batch->id,
                    'qty' => 1,
                    'units_per_pack' => 1,
                    'unit_price' => 100.00,
                    'gst_percent' => 12.00,
                ]],
                'charges' => $charges,
            ], $overrides));
    }

    public function test_income_charge_is_priced_into_the_payable_and_stored(): void
    {
        $res = $this->sell([[
            'external_id' => 'chg_courier_1',
            'head_code' => 'COURIER',
            'amount' => 100,
            'gst_percent' => 18,
        ]]);

        $res->assertStatus(201)->assertJson(['success' => true]);

        $invoice = Invoice::with('charges.allocations')->findOrFail($res->json('invoice.id'));
        // Goods 100 + 12 GST; courier 100 + 9 + 9.
        $this->assertEqualsWithDelta(100.0, (float) $invoice->taxable_subtotal, 0.01);
        $this->assertEqualsWithDelta(30.0, (float) $invoice->tax_total, 0.01);
        $this->assertEqualsWithDelta(230.0, (float) $invoice->grand_total, 0.01);

        $this->assertCount(1, $invoice->charges);
        $charge = $invoice->charges->first();
        $this->assertSame('COURIER', $charge->head_code);
        $this->assertSame('Courier Charges Collected', $charge->head_name);
        $this->assertSame('996812', $charge->sac_code);
        $this->assertEqualsWithDelta(18.0, (float) $charge->gst_percent, 0.01);
        $this->assertEqualsWithDelta(9.0, (float) $charge->cgst_amount, 0.01);
        $this->assertEqualsWithDelta(9.0, (float) $charge->sgst_amount, 0.01);
        $this->assertEqualsWithDelta(118.0, (float) $charge->total_amount, 0.01);
        $this->assertEqualsWithDelta(100.0, (float) $charge->allocated_amount, 0.01);

        $this->assertCount(1, $charge->allocations);
        $this->assertEqualsWithDelta(100.0, (float) $charge->allocations->first()->allocated_amount, 0.01);
        $this->assertSame(
            (int) $invoice->items()->first()->id,
            (int) $charge->allocations->first()->invoice_item_id
        );
    }

    public function test_expense_ledger_cannot_be_charged_on_a_sale(): void
    {
        $res = $this->sell([[
            'head_code' => 'FREIGHT',
            'amount' => 50,
        ]]);

        $res->assertStatus(422);
        $this->assertStringContainsString('expense ledger', (string) $res->json('message'));
        $this->assertSame(0, Invoice::where('store_id', $this->store->id)->count());
    }

    public function test_unknown_charge_head_is_refused(): void
    {
        $res = $this->sell([[
            'head_code' => 'NOT-A-HEAD',
            'amount' => 50,
        ]]);

        $res->assertStatus(422);
        $this->assertStringContainsString('does not exist in this store', (string) $res->json('message'));
    }

    public function test_hn_summary_publishes_the_own_rate_ledger_as_its_own_sac_line(): void
    {
        $this->sell([[
            'head_code' => 'COURIER',
            'amount' => 100,
            'gst_percent' => 18,
        ]])->assertStatus(201);

        $res = $this->withHeader('X-Store-Id', $this->store->id)->getJson(
            '/api/reports/hsn-summary?store_id=' . $this->store->id
                . '&start_date=' . now()->toDateString() . '&end_date=' . now()->toDateString()
        );
        $res->assertOk();

        $sacRow = collect($res->json('hsn_records'))->firstWhere('hsn_code', '996812');
        $this->assertNotNull($sacRow, 'the courier ledger must be reported as its own SAC line');
        $this->assertEqualsWithDelta(18.0, (float) $sacRow['rate'], 0.01);
        $this->assertEqualsWithDelta(100.0, (float) $sacRow['taxable_value'], 0.01);
        $this->assertEqualsWithDelta(9.0, (float) $sacRow['cgst_amount'], 0.01);
        $this->assertEqualsWithDelta(9.0, (float) $sacRow['sgst_amount'], 0.01);
        $this->assertEqualsWithDelta(18.0, (float) $sacRow['total_tax'], 0.01);
        $this->assertEqualsWithDelta(0.0, (float) $sacRow['total_qty'], 0.01);

        $goodsRow = collect($res->json('hsn_records'))->firstWhere('hsn_code', 'OTHER');
        $this->assertNotNull($goodsRow);
        $this->assertEqualsWithDelta(100.0, (float) $goodsRow['taxable_value'], 0.01);
    }

    public function test_gstr1_b2cs_carries_the_own_rate_ledger_base_beside_its_tax(): void
    {
        $this->sell([[
            'head_code' => 'COURIER',
            'amount' => 100,
            'gst_percent' => 18,
        ]])->assertStatus(201);

        $res = $this->withHeader('X-Store-Id', $this->store->id)->getJson(
            '/api/reports/gstr-1?store_id=' . $this->store->id
                . '&start_date=' . now()->toDateString() . '&end_date=' . now()->toDateString()
        );
        $res->assertOk();

        $b2cs = collect($res->json('table_7_b2c_small'));
        $this->assertCount(1, $b2cs);
        // Goods ₹100 + courier ₹100 base, ₹30 tax, ₹230 invoiced — the table must foot.
        $this->assertEqualsWithDelta(200.0, (float) $b2cs[0]['taxable_value'], 0.01);
        $this->assertEqualsWithDelta(30.0, (float) $b2cs[0]['tax_amount'], 0.01);
        $this->assertEqualsWithDelta(15.0, (float) $b2cs[0]['cgst_amount'], 0.01);
    }

    public function test_admin_gstr1_reports_the_ledger_on_the_same_base(): void
    {
        $this->sell([[
            'head_code' => 'COURIER',
            'amount' => 100,
            'gst_percent' => 18,
        ]])->assertStatus(201);

        $admin = User::create([
            'name' => 'Reports Admin',
            'email' => 'charges-reports@test.in',
            'password' => bcrypt('password123'),
            'role' => 'super_admin',
            'store_id' => null,
            'allowed_store_ids' => null,
        ]);

        $res = $this->actingAs($admin, 'sanctum')
            ->withHeader('X-Store-Id', (string) $this->store->id)
            ->getJson(
                '/api/admin/reports/gstr1?store_id=' . $this->store->id
                    . '&start_date=' . now()->toDateString() . '&end_date=' . now()->toDateString()
            );
        $res->assertOk();

        $this->assertEqualsWithDelta(200.0, (float) $res->json('table_7_b2cs.taxable_value'), 0.01);
        $this->assertEqualsWithDelta(30.0, (float) $res->json('table_7_b2cs.tax_amount'), 0.01);

        $sacRow = collect($res->json('table_12_hsn'))->firstWhere('hsn_code', '996812');
        $this->assertNotNull($sacRow, 'the admin HSN table must carry the courier SAC line');
        $this->assertEqualsWithDelta(100.0, (float) $sacRow['taxable_value'], 0.01);
        $this->assertEqualsWithDelta(18.0, (float) $sacRow['total_tax'], 0.01);
    }

    public function test_hn_summary_leaves_an_assessable_ledger_inside_the_item_values(): void
    {
        MasterLookup::create([
            'store_id' => $this->store->id,
            'type' => 'charge_head',
            'name' => 'Freight Collected',
            'code' => 'FRTC',
            'config' => [
                'ledger_type' => 'income',
                'gst_percent' => 0,
                'sac_code' => '9965',
                'include_in_assessable' => true,
                'allowed_sign' => 'both',
                'default_treatment' => 'add_to_cost',
                'default_spread_method' => 'value',
                'default_itc_eligibility' => 'eligible',
            ],
            'is_active' => true,
        ]);

        $this->sell([[
            'head_code' => 'FRTC',
            'amount' => 50,
        ]])->assertStatus(201);

        // The ₹50 joined the goods' taxable value and was taxed at the item's 12%.
        $invoice = Invoice::latest('id')->firstOrFail();
        $this->assertEqualsWithDelta(150.0, (float) $invoice->taxable_subtotal, 0.01);
        $this->assertEqualsWithDelta(18.0, (float) $invoice->tax_total, 0.01);

        $res = $this->withHeader('X-Store-Id', $this->store->id)->getJson(
            '/api/reports/hsn-summary?store_id=' . $this->store->id
                . '&start_date=' . now()->toDateString() . '&end_date=' . now()->toDateString()
        );
        $res->assertOk();

        $this->assertNull(
            collect($res->json('hsn_records'))->firstWhere('hsn_code', '9965'),
            'an assessable ledger is already inside the item values and must not be a SAC line too'
        );

        $goodsRow = collect($res->json('hsn_records'))->firstWhere('hsn_code', 'OTHER');
        $this->assertNotNull($goodsRow);
        $this->assertEqualsWithDelta(150.0, (float) $goodsRow['taxable_value'], 0.01);
        $this->assertEqualsWithDelta(18.0, (float) $goodsRow['total_tax'], 0.01);
    }

    public function test_sync_push_prices_the_same_charge_and_resync_is_idempotent(): void
    {
        $payload = [
            'invoices' => [[
                'external_id' => 'ext_charge_sync_1',
                'invoice_number' => 'INV-CHG-SYNC-1',
                'store_id' => $this->store->id,
                'counter_code' => 'C01',
                'invoice_date' => now()->toDateString(),
                'customer_name' => 'Walk-in Customer',
                'payment_mode' => 'Cash',
                // The till always pushes the header its screen showed.
                'subtotal' => 100.00,
                'taxable_subtotal' => 100.00,
                'tax_total' => 30.00,
                'cgst_total' => 15.00,
                'sgst_total' => 15.00,
                'round_off' => 0.00,
                'grand_total' => 230.00,
                'paid_amount' => 230.00,
                'payments' => [['mode' => 'Cash', 'amount' => 230.00]],
                'items' => [[
                    'product_id' => $this->product->id,
                    'product_name' => 'Charge Tablets',
                    'batch_no' => 'BCH-CHG-1',
                    'qty' => 1,
                    'loose_qty' => 0,
                    'units_per_pack' => 1,
                    'unit_price' => 100.00,
                    'mrp' => 150.00,
                    'gst_percent' => 12.00,
                ]],
                'charges' => [[
                    'external_id' => 'chg_courier_sync_1',
                    'head_code' => 'COURIER',
                    'amount' => 100,
                    'gst_percent' => 18,
                ]],
            ]],
        ];

        $this->postJson('/api/sync/push/invoices', $payload)->assertStatus(200)->assertJson(['success' => true]);
        $this->postJson('/api/sync/push/invoices', $payload)->assertStatus(200)->assertJson(['success' => true]);

        $invoice = Invoice::where('invoice_number', 'INV-CHG-SYNC-1')->firstOrFail();
        $this->assertSame(1, InvoiceCharge::where('invoice_id', $invoice->id)->count());

        $charge = InvoiceCharge::where('invoice_id', $invoice->id)->firstOrFail();
        $this->assertSame('COURIER', $charge->head_code);
        $this->assertSame('ext_charge_sync_1|chg_courier_sync_1', $charge->external_id);
        $this->assertEqualsWithDelta(118.0, (float) $charge->total_amount, 0.01);

        $this->assertEqualsWithDelta(100.0, (float) $invoice->taxable_subtotal, 0.01);
        $this->assertEqualsWithDelta(30.0, (float) $invoice->tax_total, 0.01);
        $this->assertEqualsWithDelta(230.0, (float) $invoice->grand_total, 0.01);
    }
}