<?php

namespace Tests\Feature\Reports;

use App\Models\Party;
use App\Models\Product;

/** T1.8: the sales family of counter reports, read from the server's book. */
class TillSalesReportsTest extends ReportTestCase
{
    private Product $dolo;

    protected function setUp(): void
    {
        parent::setUp();

        $ravi = Party::create(['store_id' => $this->store->id, 'name' => 'Ravi', 'phone' => '9800000001', 'type' => 'customer']);
        $this->dolo = Product::create(['store_id' => $this->store->id, 'name' => 'Dolo 650', 'generic_name' => 'Paracetamol',
            'hsn_sac_code' => '30049011', 'barcode' => 'D650', 'gst_percent' => 12]);

        $a = $this->bill('INV/2627/000001', '2026-11-05', 224.00, ['customer_id' => $ravi->id, 'customer_name' => 'Ravi', 'discount_total' => 20]);
        $this->line($a, ['product_id' => $this->dolo->id, 'product_name' => 'Dolo 650', 'qty' => 2, 'total_amount' => 224,
            'cgst_amount' => 12, 'sgst_amount' => 12, 'discount_amount' => 20]);

        $b = $this->bill('INV/2627/000002', '2026-11-09', 112.00, ['customer_id' => $ravi->id, 'customer_name' => 'Ravi']);
        $this->line($b, ['product_id' => $this->dolo->id, 'product_name' => 'Dolo 650', 'qty' => 1, 'total_amount' => 112,
            'cgst_amount' => 6, 'sgst_amount' => 6]);

        $r = $this->bill('SRN/2627/000001', '2026-11-10', 112.00, [
            'module_key' => 'credit_note', 'customer_id' => $ravi->id, 'customer_name' => 'Ravi',
            'subtotal' => 100, 'tax_total' => 12, 'original_invoice_number' => 'INV/2627/000002', 'cancel_reason' => 'Expired strip',
        ]);
        $this->line($r, ['product_id' => $this->dolo->id, 'product_name' => 'Dolo 650', 'qty' => 1, 'total_amount' => 112,
            'cgst_amount' => 6, 'sgst_amount' => 6]);

        $this->bill('INV/2627/000003', '2026-11-11', 50.00, ['customer_name' => 'Asha', 'discount_total' => 5]);
        $this->bill('INV/2627/000004', '2026-11-12', 70.00, ['status' => 'cancelled', 'cancel_reason' => 'Wrong item',
            'counter_code' => 'C01', 'cancelled_at' => '2026-11-12 10:00:00', 'discount_total' => 9]);
        $this->bill('INV/2627/000005', '2026-11-13', 30.00, ['customer_name' => '']);
        $this->bill('X/1', '2026-11-05', 999.00, ['customer_name' => 'Ravi', 'discount_total' => 50], $this->other);
    }

    public function test_sales_return_register(): void
    {
        $res = $this->report('sales-return-register');
        $row = $res->json('rows.0');

        $this->assertSame(1, $res->json('total_count'));
        $this->assertSame('SRN/2627/000001', $row['return_number']);
        $this->assertSame('INV/2627/000002', $row['original_invoice_number']);
        $this->assertSame('Expired strip', $row['return_reason']);
        $this->assertSame(1, $row['items_count']);
        $this->assertEquals(100.0, $row['subtotal']);
        $this->assertEquals(112.0, $row['refund_amount']);
        $this->assertEquals(112.0, $res->json('summary.refund_amount'));
    }

    public function test_cancelled_bills_keep_their_number_and_say_why(): void
    {
        $res = $this->report('cancelled-bills');
        $row = $res->json('rows.0');

        $this->assertSame(['INV/2627/000004'], $this->column($res, 'invoice_number'));
        $this->assertSame('Wrong item', $row['cancel_reason']);
        $this->assertSame('C01', $row['user_counter']);
        $this->assertSame(strtotime('2026-11-12 10:00:00') * 1000, $row['cancelled_at']);
    }

    public function test_customer_wise_sales_nets_returns_and_counts_only_sales(): void
    {
        $rows = collect($this->report('customer-wise-sales')->json('rows'))->keyBy('customer_name');

        $ravi = $rows['Ravi'];
        $this->assertSame(2, $ravi['invoice_count']);
        $this->assertEquals(224.0, $ravi['total_spend'], '224 + 112 - 112 returned');
        $this->assertEquals(112.0, $ravi['avg_basket_value']);
        $this->assertSame('9800000001', $ravi['phone'], 'filled from the customer record');
        $this->assertSame('2026-11-10', $ravi['last_visit_date']);
        $this->assertArrayHasKey('Asha', $rows->all());
        $this->assertArrayHasKey('Counter Customer', $rows->all(), 'a bill with no customer is the walk-in row');
        $this->assertSame('Ravi', $this->report('customer-wise-sales')->json('rows.0.customer_name'), 'biggest spender first');
    }

    public function test_item_wise_sales_nets_returns_per_product(): void
    {
        $res = $this->report('item-wise-sales');
        $row = $res->json('rows.0');

        $this->assertSame((string) $this->dolo->id, $row['product_id']);
        $this->assertSame('Paracetamol', $row['generic_name']);
        $this->assertSame('30049011', $row['hsn_code']);
        $this->assertEquals(2.0, $row['qty_sold'], '2 + 1 - 1 returned');
        $this->assertEquals(224.0, $row['total_revenue']);
        $this->assertEquals(24.0, $row['total_tax']);
        $this->assertEquals(200.0, $row['taxable_amount']);
        $this->assertEquals(112.0, $row['avg_rate']);
        $this->assertSame(['Dolo 650'], $this->column($this->report('item-wise-sales', ['q' => 'paraceta']), 'product_name'));
    }

    public function test_discount_report_lists_discounted_live_sales_only(): void
    {
        $res = $this->report('discount-report');

        $this->assertSame(['INV/2627/000001', 'INV/2627/000003'], $this->column($res, 'invoice_number'));
        $this->assertEquals(244.0, $res->json('rows.0.gross_subtotal'));
        $this->assertEquals(8.2, $res->json('rows.0.discount_percent'));
        $this->assertEquals(25.0, $res->json('summary.discount_amount'));
    }

    public function test_every_sales_report_is_registered_and_store_scoped(): void
    {
        foreach (['sales-register', 'sales-return-register', 'cancelled-bills', 'customer-wise-sales', 'item-wise-sales', 'discount-report'] as $key) {
            $body = $this->report($key)->assertOk()->getContent();
            $this->assertStringNotContainsString('X/1', $body, "{$key} leaked another store's bill");
            $this->assertStringNotContainsString('999', $body, "{$key} leaked another store's amount");
        }
    }
}
