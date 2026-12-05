<?php

namespace Tests\Feature\Reports;

use App\Models\Product;
use App\Models\ProductBatch;
use Illuminate\Support\Facades\DB;

/** T1.8: inventory reports from the server's batches and stock ledger. */
class TillInventoryReportsTest extends ReportTestCase
{
    private Product $dolo;
    private Product $vicks;
    private Product $zinc;

    protected function setUp(): void
    {
        parent::setUp();

        $this->dolo = $this->product('Dolo 650', 'Paracetamol', 20, 12);
        $this->vicks = $this->product('Vicks', 'Menthol', 5, 50);
        $this->zinc = $this->product('Zincovit', 'Zinc', 0, 90);

        $this->batch($this->dolo, 'D1', '2026-12-10', 30, 8, 12);   // expires 10 days after 2026-11-30
        $this->batch($this->dolo, 'D2', '2027-09-30', 20, 9, 12);
        $this->batch($this->vicks, 'V1', '2026-11-20', 4, 40, 50);  // already expired, low stock
        $this->batch($this->zinc, 'Z1', '2028-01-31', 0, 70, 90);   // out of stock

        // Sales: Dolo sold 60 units over the month on 3 bills, one return of 5; Vicks last sold in August.
        foreach ([['2026-11-02', 30], ['2026-11-15', 20], ['2026-11-28', 10]] as $i => [$date, $qty]) {
            $bill = $this->bill('INV/2627/00000' . ($i + 1), $date, $qty * 12);
            $this->line($bill, ['product_id' => $this->dolo->id, 'product_name' => 'Dolo 650', 'qty' => $qty, 'total_amount' => $qty * 12]);
        }
        $ret = $this->bill('SRN/2627/000001', '2026-11-29', 60, ['module_key' => 'credit_note']);
        $this->line($ret, ['product_id' => $this->dolo->id, 'product_name' => 'Dolo 650', 'qty' => 5, 'total_amount' => 60]);
        $old = $this->bill('INV/2627/000000', '2026-08-01', 50);
        $this->line($old, ['product_id' => $this->vicks->id, 'product_name' => 'Vicks', 'qty' => 1, 'total_amount' => 50]);

        $sale = $this->bill('INV/2627/000009', '2026-11-05', 24);
        DB::table('stock_ledger_entries')->insert([
            ['store_id' => $this->store->id, 'product_id' => $this->dolo->id, 'batch_id' => null, 'event_type' => 'SALE',
             'qty_delta' => -2, 'reference_type' => 'INVOICE', 'reference_id' => (string) $sale->id,
             'created_at' => '2026-11-05 10:00:00', 'updated_at' => '2026-11-05 10:00:00'],
            ['store_id' => $this->store->id, 'product_id' => $this->dolo->id, 'batch_id' => null, 'event_type' => 'ADMIN_CORRECTION',
             'qty_delta' => 3, 'reference_type' => 'batch_edit', 'reference_id' => '1',
             'created_at' => '2026-11-06 10:00:00', 'updated_at' => '2026-11-06 10:00:00'],
            ['store_id' => $this->other->id, 'product_id' => $this->dolo->id, 'batch_id' => null, 'event_type' => 'SALE',
             'qty_delta' => -99, 'reference_type' => 'INVOICE', 'reference_id' => '1',
             'created_at' => '2026-11-06 10:00:00', 'updated_at' => '2026-11-06 10:00:00'],
        ]);
    }

    private function product(string $name, string $generic, float $reorder, float $rate): Product
    {
        return Product::create(['store_id' => $this->store->id, 'name' => $name, 'generic_name' => $generic,
            'barcode' => 'B' . uniqid(), 'gst_percent' => 12, 'reorder_level' => $reorder, 'sel_rate' => $rate, 'mrp' => $rate, 'is_active' => true]);
    }

    private function batch(Product $p, string $no, string $expiry, float $qty, float $cost, float $mrp): void
    {
        ProductBatch::create(['store_id' => $this->store->id, 'product_id' => $p->id, 'batch_no' => $no, 'expiry_date' => $expiry,
            'stock_qty' => $qty, 'purchase_rate' => $cost, 'mrp' => $mrp, 'selling_rate' => $mrp]);
    }

    public function test_stock_summary_values_each_batch(): void
    {
        $res = $this->report('stock-summary', ['stock_filter' => 'positive']);

        $this->assertSame(3, $res->json('total_count'));
        $this->assertEquals(30 * 8 + 20 * 9 + 4 * 40, $res->json('summary.purchase_valuation'));
        $this->assertSame(['Z1'], $this->column($this->report('stock-summary', ['stock_filter' => 'zero']), 'batch_no'));
    }

    public function test_low_stock_reorder_flags_out_of_stock_as_critical(): void
    {
        $rows = collect($this->report('low-stock-reorder')->json('rows'))->keyBy('product_name');

        $this->assertSame(['Zincovit', 'Vicks'], $rows->keys()->all(), 'deficit order: Zincovit (10 short), Vicks (1 short)');
        $this->assertSame('CRITICAL OUT OF STOCK', $rows['Zincovit']['stock_status']);
        $this->assertEquals(10.0, $rows['Zincovit']['reorder_level'], 'default level when none is set');
        $this->assertSame(20, $rows['Zincovit']['suggested_order_qty']);
        $this->assertEquals(70.0, $rows['Zincovit']['purchase_rate'], 'latest batch cost');
        $this->assertSame(['Vicks'], $this->column($this->report('low-stock-reorder', ['urgency' => 'low']), 'product_name'));
    }

    public function test_near_expiry_counts_days_from_the_window_end(): void
    {
        $rows = collect($this->report('near-expiry', ['threshold_days' => 60])->json('rows'))->keyBy('batch_no');

        $this->assertSame(['V1', 'D1'], $rows->keys()->all());
        $this->assertSame(-10, $rows['V1']['days_remaining']);
        $this->assertSame('expired', $rows['V1']['urgency']);
        $this->assertSame(10, $rows['D1']['days_remaining']);
        $this->assertSame('critical', $rows['D1']['urgency']);
        $this->assertEquals(360.0, $rows['D1']['loss_risk_value']);
        $this->assertSame(['V1'], $this->column($this->report('near-expiry', ['threshold_days' => 0]), 'batch_no'));
    }

    public function test_slow_dead_stock_uses_the_last_sale(): void
    {
        $rows = collect($this->report('slow-dead-stock', ['dormancy_days' => 30])->json('rows'))->keyBy('batch_no');

        $this->assertSame(['V1'], $rows->keys()->all(), 'Dolo sold this month; Zincovit has no stock');
        $this->assertSame('2026-08-01', $rows['V1']['last_sale_date']);
        $this->assertSame(121, $rows['V1']['days_dormant']);
        $this->assertSame('DEAD STOCK (90D+)', $rows['V1']['dormancy_status']);
    }

    public function test_fast_moving_stock_nets_returns_and_measures_velocity(): void
    {
        $row = $this->report('fast-moving-stock')->assertOk()->json('rows.0');

        $this->assertSame('Dolo 650', $row['product_name']);
        $this->assertEquals(55.0, $row['total_units_sold']);
        $this->assertSame(3, $row['sales_frequency']);
        $this->assertEquals(1.83, $row['daily_velocity']);
        $this->assertSame(27, $row['days_of_stock_cover']);
        $this->assertSame('VERY FAST (A)', $row['velocity_rank']);
    }

    public function test_stock_movement_ledger_reads_the_stock_ledger(): void
    {
        $res = $this->report('stock-movement-ledger', ['sort' => 'date', 'dir' => 'asc']);

        $this->assertSame(
            [['SALE', 'INV/2627/000009', 0.0, 2.0], ['ADJUSTMENT', 'BATCH_EDIT-1', 3.0, 0.0]],
            array_map(fn ($r) => [$r['voucher_type'], $r['voucher_no'], (float) $r['inward_qty'], (float) $r['outward_qty']], $res->json('rows'))
        );
        $this->assertSame(['ADJUSTMENT'], $this->column($this->report('stock-movement-ledger', ['movement_type' => 'ADJUSTMENT']), 'voucher_type'));
    }
}
