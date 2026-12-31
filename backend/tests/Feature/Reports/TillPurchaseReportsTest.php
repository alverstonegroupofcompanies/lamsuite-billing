<?php

namespace Tests\Feature\Reports;

use App\Models\Expense;
use App\Models\Party;
use App\Models\PaymentAllocation;
use App\Models\Product;
use App\Models\Purchase;
use App\Models\PurchaseItem;
use App\Models\SupplierPayment;

/** T1.8: purchase and supplier reports, read from the server's book. */
class TillPurchaseReportsTest extends ReportTestCase
{
    private Party $cipla;
    private Product $dolo;
    private Purchase $billA;

    protected function setUp(): void
    {
        parent::setUp();

        $this->cipla = Party::create(['store_id' => $this->store->id, 'name' => 'Cipla Dist', 'phone' => '9811111111', 'type' => 'supplier']);
        $this->dolo = Product::create(['store_id' => $this->store->id, 'name' => 'Dolo 650', 'hsn_sac_code' => '30049011', 'barcode' => 'D', 'gst_percent' => 12]);

        // Old bill (before the window), unpaid: opening balance 100.
        $this->purchase('PUR/2526/000090', '2026-08-01', 100, 0);
        // Bill in the window: 1,120 payable, 120 paid at the bill, 500 paid later by a recorded payment.
        $this->billA = $this->purchase('PUR/2627/000001', '2026-11-03', 1120, 620, ['supplier_invoice_no' => 'CIP-77',
            'subtotal' => 1000, 'tax_total' => 120, 'cgst_total' => 60, 'sgst_total' => 60]);
        $this->item($this->billA, 10, 100, 1000, 60, 60, 50);
        $pay = SupplierPayment::create(['store_id' => $this->store->id, 'supplier_id' => $this->cipla->id, 'amount' => 500,
            'payment_mode' => 'NEFT', 'payment_date' => '2026-11-20', 'document_number' => 'PAY/2627/000001']);
        PaymentAllocation::create(['store_id' => $this->store->id, 'payment_type' => PaymentAllocation::TYPE_SUPPLIER_PAYMENT,
            'payment_id' => $pay->id, 'document_type' => PaymentAllocation::DOCUMENT_PURCHASE, 'document_id' => $this->billA->id, 'amount' => 500]);

        // Return of 2 strips.
        $ret = $this->purchase('PRN/2627/000001', '2026-11-10', 224, 0, ['module_key' => 'purchase_return',
            'subtotal' => 200, 'tax_total' => 24, 'supplier_invoice_no' => 'CIP-77', 'notes' => 'Damaged']);
        $this->item($ret, 2, 100, 200, 12, 12, 0);

        // Not bills: an order and a cancelled bill.
        $this->purchase('PO/2627/000001', '2026-11-04', 999, 0, ['module_key' => 'purchase_order']);
        $this->purchase('PUR/2627/000002', '2026-11-05', 777, 0, ['status' => 'cancelled']);

        Expense::create(['store_id' => $this->store->id, 'expense_number' => 'EXP/2627/000001', 'expense_head' => 'Tea',
            'amount' => 45, 'payment_mode' => 'Cash', 'expense_date' => '2026-11-07']);
    }

    private function purchase(string $number, string $date, float $grand, float $paid, array $extra = []): Purchase
    {
        return Purchase::create(array_merge([
            'store_id' => $this->store->id, 'supplier_id' => $this->cipla->id, 'supplier_name' => 'Cipla Dist',
            'invoice_number' => $number, 'document_number' => $number, 'invoice_date' => $date,
            'module_key' => 'purchase', 'subtotal' => $grand, 'tax_total' => 0, 'round_off' => 0,
            'grand_total' => $grand, 'paid_amount' => $paid, 'status' => 'received',
        ], $extra));
    }

    private function item(Purchase $p, float $packs, float $rate, float $taxable, float $cgst, float $sgst, float $allocation): void
    {
        PurchaseItem::create(['purchase_id' => $p->id, 'product_id' => $this->dolo->id, 'product_name' => 'Dolo 650',
            'qty' => $packs, 'pack_qty' => $packs, 'units_per_pack' => 1, 'purchase_rate' => $rate, 'gst_percent' => 12,
            'taxable_amount' => $taxable, 'cgst_amount' => $cgst, 'sgst_amount' => $sgst, 'tax_amount' => $cgst + $sgst,
            'total_amount' => $taxable + $cgst + $sgst, 'charge_allocation' => $allocation, 'batch_no' => 'B1']);
    }

    public function test_purchase_register_lists_bills_only_with_their_charge_summary(): void
    {
        $res = $this->report('purchase-register');
        $row = $res->json('rows.0');

        $this->assertSame(['PUR/2627/000001'], $this->column($res, 'purchase_number'));
        $this->assertSame('CIP-77', $row['supplier_invoice_no']);
        $this->assertSame('partial', $row['payment_status']);
        $this->assertSame('Dolo 650 (10)', $row['items_summary']);
        $this->assertEquals(1000.0, $row['charge_summary']['goods_taxable']);
        $this->assertEquals(1050.0, $row['charge_summary']['landed_value']);
        $this->assertSame([], $this->report('purchase-register', ['payment_status' => 'paid'])->json('rows'));
    }

    public function test_purchase_return_register(): void
    {
        $row = $this->report('purchase-return-register')->assertOk()->json('rows.0');

        $this->assertSame('PRN/2627/000001', $row['debit_note_no']);
        $this->assertSame('CIP-77', $row['original_bill_no']);
        $this->assertEquals(200.0, $row['taxable_value']);
        $this->assertSame('Damaged', $row['return_reason']);
        $this->assertSame('pending', $row['settlement_status']);
    }

    public function test_item_wise_purchase_nets_a_return_once(): void
    {
        $row = $this->report('item-wise-purchase')->assertOk()->json('rows.0');

        $this->assertEquals(8.0, $row['pack_qty']);
        $this->assertEquals(800.0, $row['taxable_amount']);
        $this->assertEquals(96.0, $row['total_tax']);
        $this->assertEquals(896.0, $row['total_cost']);
        $this->assertEquals(946.0, $row['landed_cost']);
        $this->assertEquals(100.0, $row['avg_purchase_rate']);
        $this->assertSame(1, $row['supplier_count']);
    }

    public function test_expense_register_comes_from_the_server_register(): void
    {
        $res = $this->report('expense-register');

        $this->assertContains('Tea', $this->column($res, 'head'));
        $this->assertEquals(45.0, $res->json('summary.amount'));
    }

    public function test_supplier_ageing_as_of_the_window_end(): void
    {
        $row = $this->report('supplier-ageing')->assertOk()->json('rows.0');

        $this->assertSame('Cipla Dist', $row['supplier_name']);
        $this->assertSame('9811111111', $row['phone']);
        $this->assertEquals(276.0, $row['days_0_to_30'], 'bill A: 1,120 - 620 paid - 224 sent back');
        $this->assertEquals(100.0, $row['days_91_plus'], 'the August bill');
        $this->assertEquals(376.0, $row['total_payable'], 'the same figure the ledger closes on');
        $this->assertSame(2, $row['bill_count']);
    }

    public function test_supplier_ledger_opens_with_the_prior_balance_and_counts_payments_once(): void
    {
        $rows = $this->report('supplier-ledger', ['supplier_id' => $this->cipla->id])->assertOk()->json('rows');

        $this->assertSame(
            [['PURCHASE', 'CIP-77', 1220.0], ['PAYMENT', 'PAY-PUR/2627/000001', 1100.0],
             ['DEBIT NOTE', 'PRN/2627/000001', 876.0], ['PAYMENT', 'PAY/2627/000001', 376.0]],
            array_map(fn ($r) => [$r['voucher_type'], $r['voucher_no'], (float) $r['running_balance']], $rows)
        );
    }
}
