<?php

namespace Tests\Feature\Reports;

use App\Models\InvoiceCharge;
use App\Models\Purchase;
use App\Models\PurchaseItem;

/** T1.8: GST reports, built on the server's own GST working papers. */
class TillGstReportsTest extends ReportTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $this->store->update(['state_code' => '32']);

        // B2B, intra-state: 2 lines at 12% and 5%, plus a delivery charge at 18% outside the assessable value.
        $b2b = $this->bill('INV/2627/000001', '2026-11-03', 1270.00, ['customer_gstin' => '32AAAAA0000A1Z5',
            'customer_name' => 'Kerala Pharma', 'place_of_supply' => '32-Kerala', 'tax_total' => 70]);
        $this->line($b2b, ['gst_percent' => 12, 'taxable_amount' => 500, 'cgst_amount' => 30, 'sgst_amount' => 30, 'total_amount' => 560, 'product_name' => 'A']);
        $this->line($b2b, ['gst_percent' => 5, 'taxable_amount' => 200, 'cgst_amount' => 5, 'sgst_amount' => 5, 'total_amount' => 210, 'product_name' => 'B']);
        InvoiceCharge::create(['store_id' => $this->store->id, 'invoice_id' => $b2b->id, 'external_id' => 'c1', 'seq' => 1,
            'head_code' => 'DEL', 'head_name' => 'Delivery', 'include_in_assessable' => false, 'gst_percent' => 18,
            'amount' => 100, 'taxable_amount' => 100, 'cgst_amount' => 9, 'sgst_amount' => 9, 'total_amount' => 118]);

        // Inter-state to an unregistered buyer above ₹1 lakh: B2C Large under the current threshold.
        $b2cl = $this->bill('INV/2627/000002', '2026-11-04', 120000.00, ['place_of_supply' => '29-Karnataka']);
        $this->line($b2cl, ['gst_percent' => 12, 'taxable_amount' => 107142.86, 'igst_amount' => 12857.14, 'total_amount' => 120000]);

        // Small cash bill with no item rows (header only): 12% implied by its header.
        $this->bill('INV/2627/000003', '2026-11-05', 112.00, ['taxable_subtotal' => 100, 'tax_total' => 12, 'cgst_total' => 6, 'sgst_total' => 6]);

        $note = $this->bill('SRN/2627/000001', '2026-11-06', 56.00, ['module_key' => 'credit_note']);
        $this->line($note, ['gst_percent' => 12, 'taxable_amount' => 50, 'cgst_amount' => 3, 'sgst_amount' => 3, 'total_amount' => 56]);

        // Inward: one eligible bill at 12%.
        $p = Purchase::create(['store_id' => $this->store->id, 'supplier_name' => 'Cipla', 'supplier_gstin' => '32BBBBB1111B1Z5',
            'invoice_number' => 'PUR/2627/000001', 'supplier_invoice_no' => 'CIP-1', 'invoice_date' => '2026-11-02', 'module_key' => 'purchase',
            'subtotal' => 400, 'tax_total' => 48, 'cgst_total' => 24, 'sgst_total' => 24, 'grand_total' => 448, 'paid_amount' => 0,
            'status' => 'received', 'itc_eligibility' => 'eligible']);
        PurchaseItem::create(['purchase_id' => $p->id, 'product_name' => 'A', 'qty' => 4, 'pack_qty' => 4, 'purchase_rate' => 100,
            'gst_percent' => 12, 'taxable_amount' => 400, 'cgst_amount' => 24, 'sgst_amount' => 24, 'tax_amount' => 48, 'total_amount' => 448, 'batch_no' => 'X']);
    }

    public function test_gstr1_places_each_document_and_splits_rates(): void
    {
        $rows = $this->report('gstr1-summary')->assertOk()->json('rows');
        $keyed = collect($rows)->map(fn ($r) => [$r['document_number'], $r['section_table'], $r['rate'], $r['taxable_value']])->all();

        $this->assertContains(['INV/2627/000001', 'Table 4: B2B Invoices', 5, 200], $keyed);
        $this->assertContains(['INV/2627/000001', 'Table 4: B2B Invoices', 12, 500], $keyed);
        $this->assertContains(['INV/2627/000001', 'Table 4: B2B Invoices', 18, 100], $keyed, 'own-rate charge joins its rate');
        $this->assertContains(['INV/2627/000002', 'Table 5: B2C Large', 12, 107142.86], $keyed);
        $this->assertContains(['INV/2627/000003', 'Table 7: B2C Small', 12, 100], $keyed, 'header-only bill at its implied rate');
        $this->assertContains(['SRN/2627/000001', 'Table 9: Credit/Debit Notes', 12, -50], $keyed, 'a note takes its tax back off the totals');

        $this->assertSame(['INV/2627/000002'], array_values(array_unique(
            $this->column($this->report('gstr1-summary', ['section' => 'b2c_large']), 'document_number')
        )));
    }

    public function test_the_b2c_large_threshold_is_configurable(): void
    {
        config(['gst.b2cl_threshold' => 250000]);

        $sections = collect($this->report('gstr1-summary')->json('rows'))->where('document_number', 'INV/2627/000002')->pluck('section_table')->unique()->all();
        $this->assertSame(['Table 7: B2C Small'], array_values($sections));
    }

    public function test_gst_slab_report_sets_output_against_input(): void
    {
        $twelve = collect($this->report('gst-slab-report')->assertOk()->json('rows'))->firstWhere('tax_rate', 12);

        $this->assertEquals(400.0, $twelve['inward_taxable']);
        $this->assertEquals(48.0, $twelve['total_input_tax']);
        $this->assertGreaterThan(0, $twelve['outward_taxable']);
        $this->assertEquals(round($twelve['total_output_tax'] - 48, 2), $twelve['net_tax_payable']);
    }

    public function test_gstr3b_sections_come_from_the_working_paper(): void
    {
        $rows = collect($this->report('gstr-3b-summary')->assertOk()->json('rows'))->keyBy('section_key');

        $this->assertSame(['3.1(a)', '3.1(c)', '3.1(d)', '4(A)(5)', '4(D)', 'Net Payable'], $rows->keys()->all());
        $this->assertEquals(48.0, $rows['4(A)(5)']['total_tax']);
    }

    public function test_hsn_summary_and_tax_audit_answer_through_the_door(): void
    {
        $hsn = $this->report('hsn-summary')->assertOk();
        $this->assertNotEmpty($hsn->json('rows'));
        $this->assertArrayHasKey('central_tax', $hsn->json('rows.0'));

        $audit = $this->report('tax-reconciliation')->assertOk();
        $this->assertSame(4, $audit->json('summary.total_audited'));
    }

    public function test_gstr2_itc_lists_the_supplier_document(): void
    {
        $row = $this->report('gstr-2-itc')->assertOk()->json('rows.0');

        $this->assertSame('CIP-1', $row['invoice_number']);
        $this->assertSame('Regular', $row['invoice_type']);
        $this->assertEquals(48.0, $row['total_tax']);
        $this->assertSame('eligible', $row['itc_eligibility']);
    }
}
