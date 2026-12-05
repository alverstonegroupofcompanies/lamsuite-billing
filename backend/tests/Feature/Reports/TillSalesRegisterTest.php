<?php

namespace Tests\Feature\Reports;

use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\Invoice;
use App\Models\InvoiceCharge;
use App\Models\InvoiceItem;
use App\Models\Store;
use App\Services\Counter\CounterActionRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T1.8 / ONL-001 (CR 2026-12-05): the counter's reports come from the server.
 * First report on the shared door: the sales register, with the same row shape
 * the till's grid already renders (SalesRegisterRow), computed from the store's
 * book rather than whatever bills this device happened to hold.
 */
class TillSalesRegisterTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private string $token;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create(['name' => 'Report Store', 'code' => 'RPT01', 'state_code' => '32', 'is_active' => true]);
        $other = Store::create(['name' => 'Other', 'code' => 'RPT02', 'state_code' => '32', 'is_active' => true]);

        $counter = Counter::create(['store_id' => $this->store->id, 'counter_code' => 'C01', 'counter_name' => 'Front']);
        $issued = ActivationKey::generateForCounter($counter);
        $this->token = $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'], 'device_uuid' => 'dev-rpt',
        ])->assertOk()->json('device_token');

        // Two lines: taxable 100 + 200, intra-state.
        $a = $this->bill('INV/2627/000001', '2026-11-10', 'Cash', 'Anu', 336.00);
        $this->line($a, 100, 6, 6, 0);
        $this->line($a, 200, 12, 12, 0);
        InvoiceCharge::create(['store_id' => $this->store->id, 'invoice_id' => $a->id, 'external_id' => 'ch-del', 'seq' => 1, 'head_code' => 'DEL', 'head_name' => 'Delivery',
            'include_in_assessable' => false, 'amount' => 20, 'total_amount' => 23.60]);
        InvoiceCharge::create(['store_id' => $this->store->id, 'invoice_id' => $a->id, 'external_id' => 'ch-pkg', 'seq' => 2, 'head_code' => 'PKG', 'head_name' => 'Packing',
            'include_in_assessable' => true, 'amount' => 5, 'total_amount' => 5]);

        // Header only (no item rows): inter-state.
        $this->bill('INV/2627/000002', '2026-11-12', 'UPI', 'Biju Traders', 118.00, [
            'taxable_subtotal' => 100, 'igst_total' => 18, 'tax_total' => 18, 'customer_gstin' => '29ABCDE1234F1Z5',
        ]);

        $this->bill('INV/2627/000003', '2026-11-12', 'Cash', 'Cancelled Guy', 50.00, ['status' => 'cancelled']);
        $this->bill('SRN/2627/000001', '2026-11-12', 'Cash', 'Return', 50.00, ['module_key' => 'credit_note']);
        $this->bill('INV/2627/000004', '2026-12-01', 'Cash', 'Later', 10.00);
        Invoice::create(['store_id' => $other->id, 'module_key' => 'invoice', 'invoice_number' => 'X-1',
            'invoice_date' => '2026-11-11', 'grand_total' => 999, 'status' => 'issued', 'payment_mode' => 'Cash']);
    }

    private function bill(string $number, string $date, string $mode, string $customer, float $total, array $extra = []): Invoice
    {
        return Invoice::create(array_merge([
            'store_id' => $this->store->id,
            'module_key' => 'invoice',
            'invoice_number' => $number,
            'invoice_date' => $date,
            'customer_name' => $customer,
            'payment_mode' => $mode,
            'grand_total' => $total,
            'round_off' => 0,
            'status' => 'issued',
        ], $extra));
    }

    private function line(Invoice $invoice, float $taxable, float $cgst, float $sgst, float $igst): void
    {
        InvoiceItem::create([
            'invoice_id' => $invoice->id, 'product_name' => 'Item', 'qty' => 1, 'unit_price' => $taxable,
            'gst_percent' => 12, 'taxable_amount' => $taxable, 'cgst_amount' => $cgst, 'sgst_amount' => $sgst,
            'igst_amount' => $igst, 'tax_amount' => $cgst + $sgst + $igst, 'total_amount' => $taxable + $cgst + $sgst + $igst,
        ]);
    }

    private function report(array $query = []): \Illuminate\Testing\TestResponse
    {
        return $this->getJson('/api/till-reports/sales-register?' . http_build_query(array_merge([
            'from' => '2026-11-01', 'to' => '2026-11-30',
        ], $query)), ['X-Device-Token' => $this->token]);
    }

    public function test_the_register_lists_this_stores_active_bills_in_the_window(): void
    {
        $res = $this->report()->assertOk()->assertJsonPath('success', true)->assertJsonPath('report', 'sales-register');

        $this->assertSame(['INV/2627/000002', 'INV/2627/000001'], array_column($res->json('rows'), 'invoice_number'));
        $this->assertSame(2, $res->json('total_count'));
    }

    public function test_a_row_has_the_till_grid_shape_and_item_level_tax(): void
    {
        $row = collect($this->report()->json('rows'))->firstWhere('invoice_number', 'INV/2627/000001');

        $this->assertSame([
            'invoice_id', 'invoice_number', 'invoice_date', 'customer_name', 'customer_gstin', 'place_of_supply',
            'payment_mode', 'taxable_subtotal', 'cgst_amount', 'sgst_amount', 'igst_amount', 'tax_total',
            'charges_amount', 'round_off', 'grand_total', 'status', 'module_key', 'created_at',
        ], array_keys($row));
        $this->assertEquals(300.0, $row['taxable_subtotal']);
        $this->assertEquals(18.0, $row['cgst_amount']);
        $this->assertEquals(18.0, $row['sgst_amount']);
        $this->assertEquals(36.0, $row['tax_total']);
        $this->assertEquals(23.6, $row['charges_amount'], 'only own-rate charges, not ones inside the assessable value');
        $this->assertSame('2026-11-10', $row['invoice_date']);
    }

    public function test_a_bill_without_item_rows_falls_back_to_its_header(): void
    {
        $row = collect($this->report()->json('rows'))->firstWhere('invoice_number', 'INV/2627/000002');

        $this->assertEquals(100.0, $row['taxable_subtotal']);
        $this->assertEquals(18.0, $row['igst_amount']);
        $this->assertEquals(0.0, $row['cgst_amount']);
        $this->assertSame('29ABCDE1234F1Z5', $row['customer_gstin']);
    }

    public function test_the_summary_totals_every_matching_row_not_just_the_page(): void
    {
        $res = $this->report(['page' => 1, 'page_size' => 1])->assertOk();

        $this->assertCount(1, $res->json('rows'));
        $this->assertSame(2, $res->json('total_pages'));
        $this->assertEquals(400.0, $res->json('summary.taxable_subtotal'));
        $this->assertEquals(54.0, $res->json('summary.tax_total'));
        $this->assertEquals(454.0, $res->json('summary.grand_total'));
    }

    public function test_status_payment_mode_and_search_filters(): void
    {
        $this->assertSame(['INV/2627/000003'], array_column($this->report(['status' => 'cancelled'])->json('rows'), 'invoice_number'));
        $this->assertSame(3, $this->report(['status' => 'all'])->json('total_count'), '"All bills" includes cancelled ones');
        $this->assertSame(['INV/2627/000002'], array_column($this->report(['payment_mode' => 'upi'])->json('rows'), 'invoice_number'));
        $this->assertSame(['INV/2627/000002'], array_column($this->report(['q' => 'biju'])->json('rows'), 'invoice_number'));
    }

    public function test_sorting_is_limited_to_known_columns(): void
    {
        $asc = $this->report(['sort' => 'grand_total', 'dir' => 'asc'])->json('rows');
        $this->assertSame(['INV/2627/000002', 'INV/2627/000001'], array_column($asc, 'invoice_number'));

        $this->report(['sort' => 'invoice_number; drop table invoices', 'dir' => 'asc'])->assertStatus(422);
    }

    public function test_an_unknown_report_is_a_clear_404_and_the_window_is_required(): void
    {
        $this->getJson('/api/till-reports/no-such-report?from=2026-11-01&to=2026-11-30', ['X-Device-Token' => $this->token])
            ->assertNotFound()->assertJsonPath('error', 'REPORT_UNKNOWN');

        $this->getJson('/api/till-reports/sales-register', ['X-Device-Token' => $this->token])->assertStatus(422);
    }

    public function test_the_report_is_a_gated_report_permission(): void
    {
        $this->assertContains('sales-register', CounterActionRegistry::reportIds());
        $this->assertSame(
            ['action' => 'report.view', 'report_param' => 'key'],
            CounterActionRegistry::declaration('GET', 'till-reports/{key}')
        );
    }
}
