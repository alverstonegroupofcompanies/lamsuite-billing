<?php

namespace Tests\Feature\Reports;

use App\Models\CustomerPayment;
use App\Models\Party;
use App\Models\PaymentAllocation;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Services\TillReports\TillReportRegistry;

/** T1.8: profit, customer, pharmacy and collection reports from the server's book. */
class TillRemainingReportsTest extends ReportTestCase
{
    private Party $meera;
    private Product $med;

    protected function setUp(): void
    {
        parent::setUp();

        $this->meera = Party::create(['store_id' => $this->store->id, 'name' => 'Meera', 'phone' => '9822222222', 'type' => 'customer']);
        $this->med = Product::create(['store_id' => $this->store->id, 'name' => 'Amoxy', 'barcode' => 'AM', 'gst_percent' => 12, 'sel_rate' => 20]);
        $other = Product::create(['store_id' => $this->store->id, 'name' => 'Syrup', 'barcode' => 'SY', 'gst_percent' => 12, 'sel_rate' => 50]);

        // Two products share batch number B1 with different costs.
        ProductBatch::create(['store_id' => $this->store->id, 'product_id' => $this->med->id, 'batch_no' => 'B1', 'expiry_date' => '2028-01-31',
            'stock_qty' => 10, 'purchase_rate' => 6, 'mrp' => 20, 'selling_rate' => 20]);
        ProductBatch::create(['store_id' => $this->store->id, 'product_id' => $other->id, 'batch_no' => 'B1', 'expiry_date' => '2028-01-31',
            'stock_qty' => 10, 'purchase_rate' => 40, 'mrp' => 50, 'selling_rate' => 50]);

        // Credit bill: 10 x 10 taxable, 40 paid on the bill, 30 paid later by receipt.
        $bill = $this->bill('INV/2627/000001', '2026-11-02', 112.00, [
            'customer_id' => $this->meera->id, 'customer_name' => 'Meera', 'payment_mode' => 'Credit', 'paid_amount' => 70,
            'doctor_name' => 'Dr. Rao', 'doctor_reg_no' => 'KMC-1', 'patient_name' => 'Meera']);
        $this->line($bill, ['product_id' => $this->med->id, 'product_name' => 'Amoxy', 'batch_no' => 'B1', 'qty' => 10,
            'taxable_amount' => 100, 'cgst_amount' => 6, 'sgst_amount' => 6, 'total_amount' => 112]);

        $receipt = CustomerPayment::create(['store_id' => $this->store->id, 'customer_id' => $this->meera->id, 'amount' => 30,
            'payment_mode' => 'UPI', 'payment_date' => '2026-11-10', 'document_number' => 'RCT/2627/000001']);
        PaymentAllocation::create(['store_id' => $this->store->id, 'payment_type' => PaymentAllocation::TYPE_CUSTOMER_PAYMENT,
            'payment_id' => $receipt->id, 'document_type' => PaymentAllocation::DOCUMENT_INVOICE, 'document_id' => $bill->id, 'amount' => 30]);
    }

    public function test_profit_costs_a_line_at_its_own_products_batch(): void
    {
        $row = $this->report('gross-profit-report')->assertOk()->json('rows.0');

        $this->assertSame('Amoxy', $row['product_name']);
        $this->assertEquals(100.0, $row['taxable_revenue']);
        $this->assertEquals(60.0, $row['cost_of_goods_sold'], 'cost 6 from its own batch, matched on product and batch number');
        $this->assertEquals(40.0, $row['gross_profit']);
        $this->assertSame('HIGH MARGIN (>30%)', $row['profit_status']);
    }

    public function test_daily_profit_summary(): void
    {
        $row = $this->report('daily-profit-summary')->assertOk()->json('rows.0');

        $this->assertSame('2026-11-02', $row['date']);
        $this->assertSame(1, $row['bill_count']);
        $this->assertEquals(100.0, $row['net_sales']);
        $this->assertEquals(60.0, $row['cogs_amount']);
        $this->assertEquals(40.0, $row['margin_percent']);
    }

    public function test_customer_ageing_and_ledger_agree(): void
    {
        $ageing = $this->report('customer-ageing')->assertOk()->json('rows.0');
        $this->assertSame('Meera', $ageing['customer_name']);
        $this->assertEquals(42.0, $ageing['total_outstanding']);

        $ledger = $this->report('customer-ledger', ['customer_id' => $this->meera->id])->assertOk()->json('rows');
        $this->assertSame(
            [['INVOICE', 112.0], ['PAYMENT', 72.0], ['PAYMENT', 42.0]],
            array_map(fn ($r) => [$r['voucher_type'], (float) $r['running_balance']], $ledger),
            'the receipt is counted once: 40 taken on the bill, then 30 by receipt'
        );
    }

    public function test_pharmacy_reports(): void
    {
        $doctor = $this->report('doctor-prescription-report')->assertOk()->json('rows.0');
        $this->assertSame('Dr. Rao', $doctor['doctor_name']);
        $this->assertSame(1, $doctor['prescription_count']);
        $this->assertEquals(10.0, $doctor['total_units_dispensed']);

        $history = $this->report('patient-history', ['patient' => 'meer'])->assertOk()->json('rows.0');
        $this->assertSame('INV/2627/000001', $history['invoice_number']);
        $this->assertSame('Amoxy', $history['product_name']);

        // This store restricts no schedules, so the register is empty rather than guessed.
        $this->assertSame([], $this->report('schedule-h-register')->assertOk()->json('rows'));
    }

    public function test_daily_collection_rows_and_total(): void
    {
        $res = $this->report('daily-collection')->assertOk();

        $this->assertSame('Gross Retail Sales', $res->json('rows.0.category'));
        $this->assertCount(11, $res->json('rows'));
        $this->assertSame('TOTAL REVENUE', $res->json('summary.category'));
        $this->assertEquals($res->json('rows.2.amount'), $res->json('summary.amount'));
    }

    /** Every report answers an empty store and sorts by each column it advertises. */
    public function test_every_report_answers_and_accepts_its_own_sort_columns(): void
    {
        $this->assertCount(32, TillReportRegistry::keys());

        foreach (TillReportRegistry::keys() as $key) {
            $this->report($key)->assertOk()->assertJsonPath('report', $key);

            foreach (array_keys(TillReportRegistry::find($key)->sortable()) as $column) {
                $res = $this->report($key, ['sort' => $column, 'dir' => 'asc', 'q' => 'a']);
                $this->assertSame(200, $res->getStatusCode(), "{$key} sorted by {$column}: " . substr((string) $res->getContent(), 0, 300));
            }
        }
    }
}
