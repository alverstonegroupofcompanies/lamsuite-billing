<?php

namespace Tests\Feature;

use App\Models\CustomerPayment;
use App\Models\Invoice;
use App\Models\InvoiceItem;
use App\Models\MigrationRun;
use App\Models\MigrationUnresolvedItem;
use App\Models\Party;
use App\Models\Product;
use App\Models\Store;
use App\Services\Migration\MigrationPipelineRunner;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * MIG-03 — a migrated document is only worth what it is linked to.
 *
 * The first production import moved the money and lost the joins: a bill whose customer sat in the
 * export under a different row id became a walk-in sale, a line whose product id churned became a
 * name with no stock behind it, and a catalog that spelled its wholesale prices `stockist_rate`
 * arrived with none. Those are not arithmetic errors a reconciliation catches — the totals agree
 * while the ledger underneath is unlinked. These tests hold the handles the import has to follow.
 */
class MigrationDocumentLinkingTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Lamstone Linking Pharmacy',
            'code' => 'STR-LNK',
            'gstin' => '32ABCDE1234F1Z5',
            'state_code' => '32',
            'tax_mode' => 'exclusive',
        ]);
    }

    private function migrate(array $source): array
    {
        $migration = MigrationRun::create([
            'store_id' => $this->store->id,
            'run_uuid' => (string) Str::uuid(),
            'source_type' => 'file',
            'status' => 'running',
        ]);

        return (new MigrationPipelineRunner())->execute($migration, $source);
    }

    /** A catalog whose product states no trade price, only its batch row does. */
    private function sourceWithRates(array $batchRates): array
    {
        return [
            'products' => [[
                'id' => 701,
                'name' => 'Calpol Syrup 60ml',
                'barcode' => '8909876543210',
                'mrp' => 150,
                'sel_rate' => 135,
                'gst_percent' => 12,
                'units_per_pack' => 1,
            ]],
            'batches' => [
                array_merge([
                    'id' => 801, 'product_id' => 701, 'batch_no' => 'CP-118',
                    'expiry_date' => '2028-01-31', 'stock_qty' => 40, 'mrp' => 150,
                ], $batchRates),
            ],
        ];
    }

    public function test_trade_rates_arrive_from_whatever_key_the_old_catalog_used(): void
    {
        $source = [
            'products' => [[
                'id' => 701, 'name' => 'Calpol Syrup 60ml', 'mrp' => 150, 'sel_rate' => 135,
                'price_to_retailer' => 118, 'stockist_rate' => 112, 'sub_stockist_rate' => 108,
                'gst_percent' => 12,
            ]],
        ];

        $this->migrate($source);

        $product = Product::where('name', 'Calpol Syrup 60ml')->firstOrFail();
        $this->assertEquals(118.00, (float) $product->ptr, 'price_to_retailer never became PTR');
        $this->assertEquals(112.00, (float) $product->pts, 'stockist_rate never became PTS');
        $this->assertEquals(108.00, (float) $product->ptss, 'sub_stockist_rate never became PTSS');
    }

    public function test_a_trade_rate_kept_only_on_the_batch_row_lands_on_the_product(): void
    {
        $stats = $this->migrate($this->sourceWithRates(['ptr' => 118, 'pts' => 112]));

        $product = Product::firstOrFail();
        $this->assertEquals(118.00, (float) $product->ptr);
        $this->assertEquals(112.00, (float) $product->pts);
        $this->assertEquals(0.0, (float) $product->ptss);
        $this->assertEquals(0, $stats['blank_trade_rates'], 'a catalog whose batch row priced the drug was reported as missing rates');
    }

    public function test_a_product_stating_no_rate_under_any_key_is_listed_once(): void
    {
        $stats = $this->migrate($this->sourceWithRates([]));

        $this->assertEquals(1, $stats['blank_trade_rates']);
        $this->assertSame(1, MigrationUnresolvedItem::where('entity_type', 'product_trade_rates')->count());
        $this->assertStringContainsString('no PTR, PTS or PTSS', MigrationUnresolvedItem::where('entity_type', 'product_trade_rates')->firstOrFail()->reason);
    }

    public function test_a_run_row_reports_the_new_tallies_to_the_wizard(): void
    {
        // The till reads the saved run rather than the runner's return value, so a tally that only
        // lives in the returned array never reaches the operator.
        $this->migrate($this->sourceWithRates([]));

        $saved = MigrationRun::latest('id')->firstOrFail()->progress_stats;

        $this->assertEquals(1, $saved['blank_trade_rates']);
        $this->assertEquals(0, $saved['linked_by_handle']);
        $this->assertSame(
            MigrationUnresolvedItem::query()->count(),
            $saved['unresolved'],
            'the review tile counts something other than the list beside it'
        );
        $this->assertGreaterThanOrEqual(1, $saved['unresolved']);
    }

    public function test_a_stockist_price_never_becomes_the_shelf_price(): void
    {
        // `pts` used to sit in the selling-rate fallback list, which opened a batch priced only by
        // its stockist rate ready to sell below cost.
        $this->migrate([
            'products' => [['id' => 701, 'name' => 'Calpol Syrup 60ml', 'pts' => 112, 'mrp' => 150]],
        ]);

        $product = Product::firstOrFail();
        $this->assertEquals(0.0, (float) $product->sel_rate);
        $this->assertEquals(112.00, (float) $product->pts);
    }

    public function test_a_line_that_states_its_rate_spelling_is_normalized(): void
    {
        $source = [
            'products' => [['id' => 701, 'name' => 'Dolo 650 Tablet', 'mrp' => 35, 'sel_rate' => 30,
                'ptr' => 22, 'gst_percent' => 12, 'units_per_pack' => 10]],
            'invoices' => [[
                'id' => 901, 'bill_no' => 'ADH-SAL-0101', 'bill_date' => '10/10/2026',
                'basic_amount' => 44.00, 'gst_total' => 5.28, 'bill_amount' => 49.28,
                'items' => [['product_id' => 701, 'name' => 'Dolo 650 Tablet', 'qty' => 2,
                    'rate' => 22.00, 'billed_on' => 'Trade Price', 'tax_percent' => 12,
                    'tax_amount' => 5.28, 'total_amount' => 49.28]],
            ]],
        ];

        $this->migrate($source);

        $this->assertEquals('ptr', InvoiceItem::query()->firstOrFail()->rate_basis);
    }

    public function test_a_line_billed_at_the_documented_trade_rate_is_inferred_as_such(): void
    {
        $source = [
            'products' => [['id' => 701, 'name' => 'Dolo 650 Tablet', 'mrp' => 35, 'sel_rate' => 30,
                'ptr' => 22, 'gst_percent' => 12, 'units_per_pack' => 10]],
            'invoices' => [
                ['id' => 901, 'bill_no' => 'ADH-SAL-0102', 'bill_date' => '10/10/2026',
                    'basic_amount' => 44.00, 'gst_total' => 5.28, 'bill_amount' => 49.28,
                    'items' => [['product_id' => 701, 'name' => 'Dolo 650 Tablet', 'qty' => 2,
                        'rate' => 22.00, 'tax_percent' => 12, 'tax_amount' => 5.28, 'total_amount' => 49.28]]],
                ['id' => 902, 'bill_no' => 'ADH-SAL-0103', 'bill_date' => '11/10/2026',
                    'basic_amount' => 60.00, 'gst_total' => 7.20, 'bill_amount' => 67.20,
                    'items' => [['product_id' => 701, 'name' => 'Dolo 650 Tablet', 'qty' => 2,
                        'rate' => 30.00, 'tax_percent' => 12, 'tax_amount' => 7.20, 'total_amount' => 67.20]]],
            ],
        ];

        $this->migrate($source);

        $this->assertEquals('ptr', InvoiceItem::where('unit_price', 22)->firstOrFail()->rate_basis,
            'a line billed at PTR with no stated basis was filed as a plain selling rate');
        $this->assertNull(InvoiceItem::where('unit_price', 30)->firstOrFail()->rate_basis,
            'a line billed at the shelf price is not a statement about a trade rate');
    }

    public function test_a_line_with_a_churned_product_id_is_relinked_by_barcode(): void
    {
        $source = [
            'products' => [['id' => 701, 'name' => 'Dolo 650 Tablet', 'barcode' => '8901111222233',
                'mrp' => 35, 'sel_rate' => 30, 'ptr' => 22, 'gst_percent' => 12, 'units_per_pack' => 10]],
            'invoices' => [[
                // The row id 5555 belongs to nothing: a re-export renumbered the catalog.
                'id' => 901, 'bill_no' => 'ADH-SAL-0104', 'bill_date' => '10/10/2026',
                'basic_amount' => 60.00, 'gst_total' => 7.20, 'bill_amount' => 67.20,
                'items' => [['product_id' => 5555, 'bar_code' => '8901111222233',
                    'name' => 'DOLO 650 TABLET', 'qty' => 2, 'rate' => 30.00, 'tax_percent' => 12,
                    'tax_amount' => 7.20, 'total_amount' => 67.20]],
            ]],
        ];

        $stats = $this->migrate($source);

        $line = InvoiceItem::query()->firstOrFail();
        $this->assertSame(Product::firstOrFail()->id, $line->product_id);
        $this->assertNotNull($line->product_id, 'the barcode was never read as a product handle');
        $this->assertEquals(1, $stats['linked_by_handle']);
        $this->assertEquals(0, $stats['unlinked']);
    }

    public function test_a_customer_is_matched_on_phone_before_a_ledger_is_opened(): void
    {
        $source = [
            'customers' => [['id' => 401, 'name' => 'Vipin Kumar', 'phone' => '+91 98765-43210']],
            'invoices' => [[
                'id' => 901, 'bill_no' => 'ADH-SAL-0105', 'bill_date' => '10/10/2026',
                'customer_id' => 999, 'customer_name' => 'V Kumar', 'customer_phone' => '9876543210',
                'basic_amount' => 100.00, 'gst_total' => 12.00, 'bill_amount' => 112.00,
            ]],
        ];

        $stats = $this->migrate($source);

        $this->assertSame(1, Party::where('type', 'customer')->count(), 'a second ledger was opened for one person');
        $this->assertEquals(
            Party::where('type', 'customer')->firstOrFail()->id,
            Invoice::where('invoice_number', 'ADH-SAL-0105')->firstOrFail()->customer_id
        );
        $this->assertEquals(1, $stats['linked_by_handle']);
        $this->assertEquals(0, $stats['parties_created']);
    }

    public function test_a_supplier_is_matched_on_its_gstin(): void
    {
        $source = [
            'suppliers' => [['id' => 501, 'name' => 'Central Med Distributors', 'gstin' => '32CMDDE1234F1Z8']],
            'purchases' => [[
                'id' => 1001, 'bill_no' => 'PB-77', 'bill_date' => '01/10/2026',
                'supplier_id' => 777, 'supplier_name' => 'Central Medical Distributors',
                'gstin' => '32cmdde1234f1z8', 'basic_amount' => 2000.00, 'gst_total' => 240.00,
                'bill_amount' => 2240.00,
            ]],
        ];

        $stats = $this->migrate($source);

        $purchase = \App\Models\Purchase::where('invoice_number', 'PB-77')->firstOrFail();
        $this->assertEquals(Party::where('type', 'supplier')->firstOrFail()->id, $purchase->supplier_id);
        $this->assertEquals(1, $stats['linked_by_handle']);
        $this->assertEquals(0, $stats['parties_created']);
    }

    public function test_a_party_named_only_on_a_bill_gets_a_ledger_and_a_review_item(): void
    {
        $source = [
            'invoices' => [[
                'id' => 901, 'bill_no' => 'ADH-SAL-0106', 'bill_date' => '10/10/2026',
                'customer_id' => 999, 'customer_name' => 'Aisha Travels', 'customer_phone' => '9847011122',
                'customer_gstin' => '32AITRA1234F1Z9',
                'basic_amount' => 500.00, 'gst_total' => 60.00, 'bill_amount' => 560.00,
            ]],
        ];

        $stats = $this->migrate($source);

        $party = Party::where('type', 'customer')->firstOrFail();
        $this->assertSame('Aisha Travels', $party->name);
        $this->assertSame('9847011122', $party->phone);
        $this->assertSame('32AITRA1234F1Z9', $party->gstin);
        $this->assertEquals($party->id, Invoice::where('invoice_number', 'ADH-SAL-0106')->firstOrFail()->customer_id);
        $this->assertEquals(1, $stats['parties_created']);

        $review = MigrationUnresolvedItem::where('entity_type', 'created_party')->firstOrFail();
        $this->assertStringContainsString('Aisha Travels', $review->reason);
        $this->assertStringContainsString('Bill #ADH-SAL-0106', $review->reason);
    }

    public function test_a_credit_note_filed_before_its_bill_is_linked_to_it_afterwards(): void
    {
        $source = [
            'products' => [['id' => 701, 'name' => 'Dolo 650 Tablet', 'mrp' => 35, 'sel_rate' => 30,
                'gst_percent' => 12, 'units_per_pack' => 10]],
            // The note comes first, exactly as one legacy return table ordered its rows.
            'sales_returns' => [[
                'id' => 951, 'return_no' => 'ADH-CN-0007', 'bill_date' => '12/10/2026',
                'original_bill_number' => 'ADH-SAL-0107',
                'basic_amount' => -60.00, 'gst_total' => -7.20, 'bill_amount' => -67.20,
            ]],
            'invoices' => [[
                'id' => 901, 'bill_no' => 'ADH-SAL-0107', 'bill_date' => '10/10/2026',
                'basic_amount' => 60.00, 'gst_total' => 7.20, 'bill_amount' => 67.20,
            ]],
        ];

        $this->migrate($source);

        $note = Invoice::where('invoice_number', 'ADH-CN-0007')->firstOrFail();
        $this->assertNotNull($note->original_invoice_id, 'a note whose bill arrived later was left standing on its own');
        $this->assertSame(
            (int) Invoice::where('invoice_number', 'ADH-SAL-0107')->firstOrFail()->id,
            (int) $note->original_invoice_id
        );
    }

    public function test_a_note_whose_original_bill_is_not_in_the_source_is_listed(): void
    {
        $source = [
            'sales_returns' => [[
                'id' => 951, 'return_no' => 'ADH-CN-0008', 'bill_date' => '12/10/2026',
                'original_bill_number' => 'ADH-SAL-9999',
                'basic_amount' => -60.00, 'gst_total' => -7.20, 'bill_amount' => -67.20,
            ]],
        ];

        $stats = $this->migrate($source);

        $this->assertEquals(1, $stats['unlinked']);
        $this->assertStringContainsString(
            'ADH-SAL-9999',
            MigrationUnresolvedItem::where('entity_type', 'original_invoice')->firstOrFail()->reason
        );
    }

    public function test_a_payment_is_carried_against_the_customer_it_names(): void
    {
        $source = [
            'customer_payments' => [[
                'id' => 1, 'customer_id' => 999, 'customer_name' => 'Reem Traders',
                'customer_phone' => '9847033344', 'amount' => 1500, 'payment_date' => '05/10/2026',
            ]],
        ];

        $stats = $this->migrate($source);

        $payment = CustomerPayment::query()->firstOrFail();
        $this->assertNotNull($payment->customer_id, 'a collection was filed against nobody');
        $this->assertSame('Reem Traders', Party::whereKey($payment->customer_id)->value('name'));
        $this->assertEquals(1, $stats['parties_created']);
        $this->assertEquals(0, $stats['unlinked']);
    }

    public function test_a_recovered_held_basket_links_its_customer_and_its_lines(): void
    {
        $source = [
            'products' => [['id' => 701, 'name' => 'Dolo 650 Tablet', 'barcode' => '8901111222233',
                'mrp' => 35, 'sel_rate' => 30, 'ptr' => 22, 'gst_percent' => 12, 'units_per_pack' => 10]],
            'device_holds' => [[
                'id' => 'hold_1',
                'customer_name' => 'Walk-in Customer',
                'held_at' => 1765334400000,
                'cart_payload' => json_encode([
                    'customerPhone' => '9847055566',
                    'lines' => [[
                        'product' => ['id' => 'local-uuid-1', 'name' => 'Dolo 650 Tablet', 'barcode' => '8901111222233'],
                        'selectedBatch' => ['batch_no' => 'DL-2401', 'expiry_date' => '2028-06-30', 'mrp' => 35],
                        'qty' => 2,
                        'unit_price' => 30,
                        'rate_basis' => 'sel_rate',
                    ]],
                ]),
            ]],
        ];

        $stats = $this->migrate($source);

        $draft = Invoice::where('status', 'draft')->firstOrFail();
        $this->assertSame(1, $stats['held_bills']);
        $this->assertNull($draft->customer_id, 'an anonymous basket became a ledger called Walk-in Customer');
        $this->assertSame('9847055566', $draft->customer_phone);

        $line = InvoiceItem::where('invoice_id', $draft->id)->firstOrFail();
        $this->assertSame(Product::firstOrFail()->id, $line->product_id);
        $this->assertSame('DL-2401', $line->batch_no);
        $this->assertSame('2028-06-30', $line->expiry_date->format('Y-m-d'));
        $this->assertEquals(60.00, (float) $draft->grand_total);
    }

    public function test_replaying_a_run_does_not_duplicate_a_recovered_basket(): void
    {
        $source = [
            'device_holds' => [[
                'id' => 'hold_2',
                'customer_name' => 'Naseer Bakers',
                'cart_payload' => ['items' => [['product_name' => 'Dolo 650 Tablet', 'qty' => 1, 'rate' => 30]]],
            ]],
        ];

        $this->migrate($source);
        $this->migrate($source);

        $this->assertSame(1, Invoice::where('status', 'draft')->count());
        $this->assertSame(1, InvoiceItem::query()->count());
        $this->assertSame(1, Party::where('name', 'Naseer Bakers')->count());
    }
}
