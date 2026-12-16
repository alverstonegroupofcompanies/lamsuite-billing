<?php

namespace Tests\Feature\Reports;

use App\Models\Product;

/** A return is filed in tablets; the reports count packs, so 5 tablets of a strip of 10 is half a strip. */
class TillLooseReturnTest extends ReportTestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        $pan = Product::create(['store_id' => $this->store->id, 'name' => 'Pan 40', 'hsn_sac_code' => '30041090',
            'sel_rate' => 100, 'units_per_pack' => 10, 'gst_percent' => 12]);

        $sale = $this->bill('INV/1', '2026-11-05', 2100);
        $this->line($sale, ['product_id' => $pan->id, 'qty' => 21, 'units_per_pack' => 10, 'total_amount' => 2100]);

        $return = $this->bill('SRN/1', '2026-11-06', 50, ['module_key' => 'credit_note', 'original_invoice_number' => 'INV/1']);
        $this->line($return, ['product_id' => $pan->id, 'qty' => 5, 'units_per_pack' => 1, 'total_amount' => 50]);
    }

    public function test_returned_tablets_come_off_as_part_of_a_strip(): void
    {
        $this->assertEquals(20.5, $this->report('item-wise-sales')->json('rows.0.qty_sold'));
        $this->assertEquals(100.0, $this->report('item-wise-sales')->json('rows.0.avg_rate'));
        $this->assertEquals(20.5, $this->report('fast-moving-stock')->json('rows.0.total_units_sold'));
        $this->assertEquals(20.5, $this->report('hsn-summary')->json('rows.0.total_qty'));

        $profit = $this->report('gross-profit-report');
        $this->assertEquals(20.5, $profit->json('rows.0.qty_sold'));
        // 20.5 strips at the 70% estimate of a ₹100 strip.
        $this->assertEquals(1435.0, $profit->json('rows.0.cost_of_goods_sold'));
    }
}
