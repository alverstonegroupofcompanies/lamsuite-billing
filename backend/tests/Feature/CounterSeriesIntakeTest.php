<?php

namespace Tests\Feature;

use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\CounterSequence;
use App\Models\Invoice;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Purchase;
use App\Models\StockTransfer;
use App\Models\Store;
use App\Services\CounterSequenceService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T5.2 / CNT-014 / DOC-001 — the counter's series is frozen, so the store's one
 * continuous series numbers everything the legacy intake receives.
 *
 * An upgrading till still hands over documents it wrote before phase 1, and it
 * may hand them over under a number it wrote in the dark. This is the proof that
 * such a document is filed under the store's series, that a re-push never renames
 * or duplicates it, and that none of it moves a cursor in `counter_sequences`.
 * The freeze itself — no lease doors, a read-only adapter — is pinned by
 * NoCounterSeriesScanTest.
 */
class CounterSeriesIntakeTest extends TestCase
{
    use RefreshDatabase;

    private const DOC_TYPES = [
        'invoice',
        'sales_return',
        'quotation',
        'purchase_bill',
        'receipt',
        'stock_adjustment',
        'stock_transfer',
    ];

    private const TAILS = [
        'invoice' => 'INV',
        'sales_return' => 'SR',
        'quotation' => 'QUO',
        'purchase_bill' => 'PUR',
        'receipt' => 'REC',
        'stock_adjustment' => 'ADJ',
        'stock_transfer' => 'TRF',
    ];

    private function store(string $code): Store
    {
        return Store::create([
            'name' => "LamStone {$code}",
            'code' => $code,
            'state_code' => '32',
            'tax_mode' => 'inclusive',
            'gst_type' => 'regular',
            'is_active' => true,
        ]);
    }

    private function financialYearOf(Store $store): string
    {
        return app(\App\Services\DocumentNumbering\FinancialYearResolver::class)
            ->resolve((int) $store->id, now()->toDateString());
    }

    /** @var array<string,string> device token per "storeId:counterCode" */
    private array $tokens = [];

    /** @return array{counter:Counter, token:string, claim:array} */
    private function claim(Store $store, string $counterCode): array
    {
        $counter = Counter::create([
            'store_id' => $store->id,
            'counter_code' => $counterCode,
            'counter_name' => "{$counterCode} Counter",
            'location_name' => 'Shop floor',
        ]);

        $issued = ActivationKey::generateForCounter($counter);

        $claim = $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'],
            'device_uuid' => "dev-{$store->id}-{$counterCode}",
        ])->assertOk()->json();

        $this->tokens["{$store->id}:{$counterCode}"] = $claim['device_token'];

        return ['counter' => $counter->fresh(), 'token' => $claim['device_token'], 'claim' => $claim];
    }

    /** A till pushes its leftover queue with its own device token. */
    private function push(string $token, string $path, array $body): \Illuminate\Testing\TestResponse
    {
        return $this->postJson($path, $body, ['X-Device-Token' => $token]);
    }

    private function product(Store $store, string $name = 'Paracetamol 650mg'): array
    {
        $product = Product::create([
            'store_id' => $store->id,
            'name' => $name,
            'mrp' => 30.00,
            'sel_rate' => 25.00,
            'gst_percent' => 12.00,
            'units_per_pack' => 1,
            'current_stock' => 100,
            'hsn_sac_code' => '30049090',
            'is_active' => true,
        ]);

        $batch = ProductBatch::create([
            'store_id' => $store->id,
            'product_id' => $product->id,
            'batch_no' => 'BATCH-A',
            'expiry_date' => '2028-01-01',
            'stock_qty' => 100,
            'mrp' => 30.00,
            'purchase_rate' => 18.00,
            'selling_rate' => 25.00,
        ]);

        return ['product' => $product, 'batch' => $batch];
    }

    /** A cash bill posted straight to the server, the way an online till posts one. */
    private function bill(Store $store, array $fixture, string $counterCode, array $overrides = []): \Illuminate\Testing\TestResponse
    {
        return $this->withHeaders(['X-Device-Token' => $this->tokens["{$store->id}:{$counterCode}"] ?? ''])
            ->postJson('/api/invoices', array_merge([
                'counter_code' => $counterCode,
                'customer_name' => 'Walk-in Customer',
                'payment_mode' => 'Cash',
                'items' => [[
                    'product_id' => $fixture['product']->id,
                    'batch_id' => $fixture['batch']->id,
                    'batch_no' => 'BATCH-A',
                    'qty' => 1,
                    'unit_price' => 25.00,
                    'gst_percent' => 12.00,
                ]],
            ], $overrides));
    }

    /** @return array{external_id:string, invoice_number:string, counter_code:string, ...} */
    private function offlineBill(string $externalId, string $number, array $overrides = []): array
    {
        return array_merge([
            'external_id' => $externalId,
            'invoice_number' => $number,
            'is_offline_temp' => true,
            'counter_code' => 'C01',
            'customer_name' => 'Walk-in',
            'payment_mode' => 'Cash',
            'grand_total' => 112.00,
            'taxable_subtotal' => 100.00,
            'tax_total' => 12.00,
            'payments' => [['mode' => 'Cash', 'amount' => 112.00]],
        ], $overrides);
    }

    private function pushBills(string $token, int $storeId, array ...$bills): \Illuminate\Testing\TestResponse
    {
        return $this->push($token, '/api/sync/push/invoices', [
            'store_id' => $storeId,
            'invoices' => $bills,
        ]);
    }

    /** @return list<array<string,mixed>> the store's series, as the gap report sees it */
    private function seriesReport(int $storeId): array
    {
        return app(\App\Services\DocumentNumbering\GapReporter::class)->report($storeId);
    }

    public function test_a_claimed_counter_reads_a_complete_document_type_set(): void
    {
        $claimed = $this->claim($this->store('SEQ01'), 'C01');
        $counter = $claimed['counter'];

        $this->assertSame(
            0,
            CounterSequence::where('counter_id', $counter->id)->count(),
            'a claim seeds no series: the frozen table takes no rows from a boot'
        );

        $context = $this->getJson('/api/counter/context', ['X-Device-Token' => $claimed['token']])
            ->assertOk()
            ->json('sequences');

        $this->assertSame(self::DOC_TYPES, array_column($context['items'], 'doc_type'));

        foreach ($context['items'] as $row) {
            $this->assertSame("C01-" . self::TAILS[$row['doc_type']], $row['prefix']);
            $this->assertSame(CounterSequenceService::DEFAULT_START, $row['next_number']);
            $this->assertSame($counter->id, $row['counter_id']);
            // TALLY-01: the historic rule is reported even when nothing was ever set.
            $this->assertArrayHasKey('suffix', $row);
            $this->assertNull($row['suffix']);
            $this->assertNull($row['serial_width']);
            $this->assertFalse($row['pad_zeros']);
        }
    }

    public function test_the_claim_and_the_context_answer_with_the_same_series_manifest(): void
    {
        $claimed = $this->claim($this->store('SEQ03'), 'C01');

        $fromClaim = collect($claimed['claim']['sequences']['items'])
            ->map(fn ($r) => [$r['doc_type'], $r['prefix'], $r['next_number']])
            ->all();

        $fromContext = collect($this->getJson('/api/counter/context', ['X-Device-Token' => $claimed['token']])
            ->assertOk()
            ->json('sequences.items'))
            ->map(fn ($r) => [$r['doc_type'], $r['prefix'], $r['next_number']])
            ->all();

        // A8 promised the boot path could be fed either answer; the numbers must agree.
        $this->assertSame($fromClaim, $fromContext);
    }

    public function test_a_legacy_doc_type_name_reads_the_same_series(): void
    {
        $claimed = $this->claim($this->store('SEQ05'), 'C01');

        // The till used to say "return"; the server says "sales_return". One row.
        $this->assertSame('sales_return', CounterSequenceService::normalizeDocType('return'));
        $this->assertSame('sales_return', CounterSequenceService::forModuleKey('credit_note'));

        $items = $claimed['claim']['sequences']['items'];
        $returns = array_values(array_filter($items, fn (array $row) => $row['doc_type'] === 'sales_return'));

        $this->assertCount(1, $returns, 'an alias must not fork a second series');
    }

    public function test_two_counters_in_one_store_share_one_continuous_series(): void
    {
        $store = $this->store('SEQ11');
        $this->claim($store, 'C01');
        $this->claim($store, 'C02');
        $fixture = $this->product($store);
        $fy = $this->financialYearOf($store);

        $a1 = $this->bill($store, $fixture, 'C01')->assertStatus(201)->json('invoice.invoice_number');
        $b1 = $this->bill($store, $fixture, 'C02')->assertStatus(201)->json('invoice.invoice_number');
        $a2 = $this->bill($store, $fixture, 'C01')->assertStatus(201)->json('invoice.invoice_number');

        // DOC-001: the store owns the series; the counter is a recording on the
        // bill, never a split in the sequence.
        $this->assertSame("INV/{$fy}/0001", $a1);
        $this->assertSame("INV/{$fy}/0002", $b1);
        $this->assertSame("INV/{$fy}/0003", $a2);
        $this->assertSame(3, Invoice::count());
        $this->assertSame('C02', Invoice::where('invoice_number', $b1)->value('counter_code'));
    }

    public function test_a_temporary_number_never_persists_as_a_final_document_number(): void
    {
        $store = $this->store('SEQ12');
        $claimed = $this->claim($store, 'C01');
        $fy = $this->financialYearOf($store);

        $res = $this->pushBills($claimed['token'], $store->id,
            $this->offlineBill('offline_inv_temp_1', 'TEMP-C01-4821')
        )->assertOk();

        $this->assertSame("INV/{$fy}/0001", $res->json('renumbered.0.to'));
        $this->assertSame('TEMP-C01-4821', $res->json('renumbered.0.from'));

        $invoice = Invoice::where('external_id', 'offline_inv_temp_1')->firstOrFail();
        $this->assertSame("INV/{$fy}/0001", $invoice->invoice_number);
        $this->assertSame(0, Invoice::where('invoice_number', 'like', 'TEMP-%')->count());
        $this->assertSame(0, CounterSequence::where('counter_id', $invoice->counter_id)->count());
    }

    public function test_a_re_pushed_offline_document_keeps_the_number_it_was_given(): void
    {
        $store = $this->store('SEQ13');
        $claimed = $this->claim($store, 'C01');
        $fy = $this->financialYearOf($store);

        $this->pushBills($claimed['token'], $store->id,
            $this->offlineBill('offline_inv_temp_2', 'TEMP-C01-7712')
        )->assertOk();

        $again = $this->pushBills($claimed['token'], $store->id,
            $this->offlineBill('offline_inv_temp_2', 'TEMP-C01-7712')
        )->assertOk();

        // The till still holds its queue entry and pushes it a second time; the
        // document must not be renumbered or duplicated by that retry.
        $this->assertSame(1, Invoice::where('external_id', 'offline_inv_temp_2')->count());
        $this->assertSame("INV/{$fy}/0001", Invoice::where('external_id', 'offline_inv_temp_2')->value('invoice_number'));
        $this->assertEmpty($again->json('renumbered'), 'a retry has nothing new to name');
    }

    public function test_a_number_already_printed_in_the_field_is_kept(): void
    {
        $store = $this->store('SEQ14');
        $claimed = $this->claim($store, 'C01');
        $fixture = $this->product($store);
        $fy = $this->financialYearOf($store);

        // A v1 till worked through numbers it leased before phase 1. The bill the
        // customer holds keeps its printed number; the store's own count never
        // claims to have issued it, and the frozen table is untouched.
        $this->pushBills($claimed['token'], $store->id,
            $this->offlineBill('printed_inv_1003', 'C01-INV-1003', ['is_offline_temp' => false, 'grand_total' => 50.00])
        )->assertOk();

        $this->assertSame('C01-INV-1003', Invoice::where('external_id', 'printed_inv_1003')->value('invoice_number'));
        $this->assertSame(0, CounterSequence::where('counter_id', $claimed['counter']->id)->count());

        $next = $this->bill($store, $fixture, 'C01')->assertStatus(201)->json('invoice.invoice_number');
        $this->assertSame("INV/{$fy}/0001", $next, 'the store series is where the book continues');
    }

    public function test_a_number_another_document_already_answers_to_is_replaced(): void
    {
        $store = $this->store('SEQ15');
        $c01 = $this->claim($store, 'C01');
        $c02 = $this->claim($store, 'C02');
        $fy = $this->financialYearOf($store);

        $this->pushBills($c01['token'], $store->id,
            $this->offlineBill('first_owner_of_number', 'C01-INV-1001')
        )->assertOk();

        // A second bill arrives wearing the same number. Two documents cannot
        // share one book number, so the newcomer is filed under the store series.
        $this->push($c02['token'], '/api/sync/push/invoices', [
            'store_id' => $store->id,
            'invoices' => [$this->offlineBill('second_owner_of_number', 'C01-INV-1001', ['counter_code' => 'C02'])],
        ])->assertOk();

        $this->assertSame(2, Invoice::where('store_id', $store->id)->count());
        $this->assertSame('C01-INV-1001', Invoice::where('external_id', 'first_owner_of_number')->value('invoice_number'));
        $this->assertSame("INV/{$fy}/0001", Invoice::where('external_id', 'second_owner_of_number')->value('invoice_number'));
        $this->assertSame(1, Invoice::where('invoice_number', 'C01-INV-1001')->count());
    }

    public function test_the_number_on_the_till_is_replaced_by_the_stores_next_number(): void
    {
        $store = $this->store('SEQ20');
        $this->claim($store, 'C01');
        $fixture = $this->product($store);
        $fy = $this->financialYearOf($store);

        $first = $this->bill($store, $fixture, 'C01', ['invoice_number' => 'C01-INV-1001'])->assertStatus(201);
        $this->assertSame("INV/{$fy}/0001", $first->json('invoice.invoice_number'), 'the book number is the server\'s, not the screen\'s');

        $second = $this->bill($store, $fixture, 'C01', ['invoice_number' => 'C01-INV-1002'])->assertStatus(201);
        $this->assertSame("INV/{$fy}/0002", $second->json('invoice.invoice_number'));
    }

    public function test_every_client_number_is_replaced_by_the_store_series(): void
    {
        $store = $this->store('SEQ21');
        $this->claim($store, 'C01');
        $this->claim($store, 'C02');
        $fixture = $this->product($store);
        $fy = $this->financialYearOf($store);

        $borrowed = $this->bill($store, $fixture, 'C01', ['invoice_number' => 'C02-INV-1001'])->assertStatus(201);
        $this->assertSame("INV/{$fy}/0001", $borrowed->json('invoice.invoice_number'));

        $legacy = $this->bill($store, $fixture, 'C01', ['invoice_number' => 'INV-8301'])->assertStatus(201);
        $this->assertSame("INV/{$fy}/0002", $legacy->json('invoice.invoice_number'));

        $this->assertSame(0, Invoice::whereIn('invoice_number', ['C02-INV-1001', 'INV-8301'])->count());
    }

    public function test_a_stale_screen_number_never_duplicates_a_bill(): void
    {
        $store = $this->store('SEQ22');
        $this->claim($store, 'C01');
        $fixture = $this->product($store);
        $fy = $this->financialYearOf($store);

        $first = $this->bill($store, $fixture, 'C01', ['invoice_number' => 'C01-INV-1001'])->assertStatus(201);
        $this->assertSame("INV/{$fy}/0001", $first->json('invoice.invoice_number'));

        // A stale screen offers the same header again: the bill still takes the
        // next serial, never the same number twice.
        $second = $this->bill($store, $fixture, 'C01', ['invoice_number' => 'C01-INV-1001'])->assertStatus(201);
        $this->assertSame("INV/{$fy}/0002", $second->json('invoice.invoice_number'));
        $this->assertSame(1, Invoice::where('store_id', $store->id)->where('invoice_number', "INV/{$fy}/0001")->count());
        $this->assertSame(2, Invoice::count());
    }

    public function test_the_bill_records_the_counter_that_was_billing(): void
    {
        $store = $this->store('SEQ23');
        $claimed = $this->claim($store, 'C01');
        $fixture = $this->product($store);
        $fy = $this->financialYearOf($store);

        $this->bill($store, $fixture, 'C01')->assertStatus(201);

        $invoice = Invoice::firstOrFail();
        $this->assertSame($claimed['counter']->id, (int) $invoice->counter_id);
        $this->assertSame('C01', $invoice->counter_code);
        $this->assertSame("INV/{$fy}/0001", $invoice->invoice_number);
    }

    public function test_a_sales_return_offline_is_filed_under_the_store_credit_note_series(): void
    {
        $store = $this->store('SEQ16');
        $claimed = $this->claim($store, 'C01');
        $fy = $this->financialYearOf($store);

        $this->push($claimed['token'], '/api/sync/push/invoices', [
            'store_id' => $store->id,
            'invoices' => [[
                'external_id' => 'offline_sr_temp',
                'invoice_number' => 'TEMP-C01-SR-9001',
                'module_key' => 'credit_note',
                'counter_code' => 'C01',
                'customer_name' => 'Walk-in',
                'payment_mode' => 'Cash',
                'grand_total' => 112.00,
                'taxable_subtotal' => 100.00,
                'tax_total' => 12.00,
                'original_invoice_number' => 'C01-INV-1001',
            ]],
        ])->assertOk();

        $row = Invoice::where('external_id', 'offline_sr_temp')->firstOrFail();
        $this->assertSame("CN/{$fy}/0001", $row->invoice_number);
        $this->assertStringNotContainsString('TEMP', $row->invoice_number);
    }

    public function test_a_purchase_or_transfer_without_a_real_number_is_given_one(): void
    {
        $store = $this->store('SEQ17');
        $claimed = $this->claim($store, 'C01');
        $fy = $this->financialYearOf($store);

        $pushedPurchase = $this->push($claimed['token'], '/api/sync/push/purchases', [
            'store_id' => $store->id,
            'counter_code' => 'C01',
            'purchases' => [[
                'external_id' => 'pur-offline-1',
                'invoice_number' => 'TEMP-C01-PUR-1188',
                'supplier_name' => 'Apex Pharma',
                'purchase_date' => '2026-11-15',
                'subtotal' => 1000.00,
                'tax_total' => 120.00,
                'grand_total' => 1120.00,
                'items' => [[
                    'external_id' => 'pur-offline-1-item',
                    'product_name' => 'Amoxicillin 500mg',
                    'batch_no' => 'AMX-01',
                    'expiry_date' => '2027-12-31',
                    'qty' => 10,
                    'purchase_rate' => 100.00,
                    'gst_percent' => 12,
                    'taxable_amount' => 1000.00,
                    'total_amount' => 1120.00,
                ]],
            ]],
        ])->assertOk();

        $this->assertSame('TEMP-C01-PUR-1188', $pushedPurchase->json('renumbered.0.from'));
        $this->assertSame("PUR/2026-27/0001", $pushedPurchase->json('renumbered.0.to'));
        $this->assertSame('purchase_bill', $pushedPurchase->json('renumbered.0.doc_type'));
        $this->assertSame("PUR/2026-27/0001", Purchase::where('store_id', $store->id)->value('invoice_number'));

        $destination = $this->store('SEQ17B');
        $pushedTransfer = $this->push($claimed['token'], '/api/sync/push/transfers', [
            'store_id' => $store->id,
            'counter_code' => 'C01',
            'transfers' => [[
                'transfer_number' => 'TEMP-C01-TRF-4477',
                'destination_store_id' => $destination->id,
                'status' => 'dispatched',
                'lines' => [],
            ]],
        ])->assertOk();

        $this->assertSame(
            [['from' => 'TEMP-C01-TRF-4477', 'to' => "TRF/{$fy}/0001", 'doc_type' => 'stock_transfer']],
            array_map(
                fn (array $row) => array_intersect_key($row, ['from' => 1, 'to' => 1, 'doc_type' => 1]),
                $pushedTransfer->json('renumbered')
            )
        );
        $this->assertSame("TRF/{$fy}/0001", StockTransfer::where('from_store_id', $store->id)->value('transfer_number'));
    }

    public function test_the_intake_leaves_the_series_it_numbers_without_holes(): void
    {
        $store = $this->store('SEQ24');
        $claimed = $this->claim($store, 'C01');
        $fy = $this->financialYearOf($store);

        $this->pushBills($claimed['token'], $store->id,
            $this->offlineBill('gap_inv_1', 'TEMP-C01-1'),
            $this->offlineBill('gap_inv_2', 'TEMP-C01-2')
        )->assertOk();

        $this->assertSame(["INV/{$fy}/0001", "INV/{$fy}/0002"], Invoice::orderBy('id')->pluck('invoice_number')->all());

        foreach ($this->seriesReport($store->id) as $row) {
            $this->assertSame([], $row['missing'], $row['doc_type']);
            $this->assertSame([], $row['unattached'], $row['doc_type'] . ' was numbered but never linked');
        }

        $this->assertSame(2, DB::table('document_numbers')->where('store_id', $store->id)->count());
        $this->assertSame(0, DB::table('document_numbers')->where('store_id', $store->id)->where('document_id', 0)->count());
    }
}
