<?php

namespace Tests\Feature\Numbering;

use App\Models\Counter;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T7.3 — the one-time switch of a store's numbering to the server.
 *
 * `numbering:migrate` does two things and nothing else: it files every legacy
 * number in the registry as `legacy` (its text is never rewritten, because the
 * paper copy is already out) and it starts the server's series above every number
 * that store has already used. It is atomic per store and it leaves a proof file
 * the owner can read on the Numbering screen.
 */
class NumberingMigrateTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Migrate Store',
            'code' => 'MIG-01',
            'state_code' => '32',
            'is_active' => true,
        ]);

        DB::table('company_settings')->insert([
            'store_id' => $this->store->id,
            'key' => 'sequences',
            'value' => json_encode(['invoicePrefix' => 'INV']),
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function invoice(string $number, string $date = '2026-11-20'): int
    {
        return DB::table('invoices')->insertGetId([
            'store_id' => $this->store->id,
            'module_key' => 'invoice',
            'invoice_number' => $number,
            'invoice_date' => $date,
            'grand_total' => 100,
            'status' => 'issued',
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    /**
     * `Artisan::output()` empties the buffer it returns, so a run's text is taken
     * once and handed back for assertions.
     *
     * @param array<string, mixed> $options
     */
    private function migrate(array $options = []): string
    {
        $exit = Artisan::call('numbering:migrate', array_merge([
            '--store' => $this->store->id,
            '--dry-run' => 'false',
        ], $options));

        $output = (string) Artisan::output();
        $this->assertSame(0, $exit, $output);

        return $output;
    }

    public function test_legacy_numbers_are_filed_as_they_were_printed(): void
    {
        $first = $this->invoice('INV-0007');
        $second = $this->invoice('C1-INV-247');

        $this->migrate();

        $rows = DB::table('document_numbers')
            ->where('store_id', $this->store->id)
            ->orderBy('id')
            ->get()
            ->keyBy('document_id');

        $this->assertTrue((bool) $rows[$first]->legacy, 'a backfilled row is marked legacy');
        $this->assertSame('INV-0007', $rows[$first]->number, 'the printed text is never re-rendered');
        $this->assertSame(7, (int) $rows[$first]->serial);
        $this->assertSame('2026-27', $rows[$first]->financial_year);
        $this->assertSame('invoices', $rows[$first]->document_table);
        $this->assertSame('issued', $rows[$first]->status);

        $this->assertSame('C1-INV-247', $rows[$second]->number);
        $this->assertSame(247, (int) $rows[$second]->serial);

        $this->assertSame('INV-0007', DB::table('invoices')->where('id', $first)->value('invoice_number'));
        $this->assertSame('C1-INV-247', DB::table('invoices')->where('id', $second)->value('invoice_number'));
    }

    public function test_the_server_series_starts_above_every_number_the_store_used(): void
    {
        $this->invoice('INV-0007');
        $this->invoice('INV-1001');
        $this->invoice('INV-0247');

        $this->migrate();

        $sequence = DB::table('document_sequences')
            ->where('store_id', $this->store->id)
            ->where('doc_type', 'sales_invoice')
            ->where('financial_year', '2026-27')
            ->first();

        $this->assertNotNull($sequence);
        $this->assertSame(1002, (int) $sequence->start_number);
        $this->assertSame(1002, (int) $sequence->next_number);
        $this->assertSame('INV/2026-27/', $sequence->prefix);

        $this->invoice('INV-0400', '2026-11-25');

        DB::table('counter_sequences')->insert([
            'store_id' => $this->store->id,
            'counter_id' => Counter::create([
                'store_id' => $this->store->id,
                'counter_code' => 'C01',
                'counter_name' => 'Counter 1',
            ])->id,
            'doc_type' => 'invoice',
            'financial_year' => '2026-27',
            'prefix' => 'C1-INV',
            'next_number' => 380,
            'range_start' => 301,
            'range_end' => 380,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->migrate();

        $this->assertSame(1002, (int) DB::table('document_sequences')->where('id', $sequence->id)->value('next_number'));
    }

    public function test_numbers_the_store_took_after_the_first_run_lift_the_series(): void
    {
        $this->invoice('INV-0020');

        $this->migrate();
        $sequenceId = (int) DB::table('document_sequences')->where('doc_type', 'sales_invoice')->value('id');

        $this->invoice('INV-0060', '2026-11-28');

        $this->migrate();

        $sequence = DB::table('document_sequences')->find($sequenceId);
        $this->assertSame(61, (int) $sequence->next_number, 'a number issued after the switch still lifts the series');
        $this->assertSame(21, (int) $sequence->start_number, 'the original switch point stays on the record');

        $change = DB::table('document_sequence_changes')
            ->where('store_id', $this->store->id)
            ->where('doc_type', 'sales_invoice')
            ->orderByDesc('id')
            ->first();

        $this->assertNotNull($change, 'a series that moved is audited');
        $this->assertStringContainsString('legacy', strtolower((string) $change->reason));
    }

    public function test_the_next_number_the_server_issues_is_the_one_above_the_legacy_highest(): void
    {
        $this->invoice('INV-0100');
        $this->invoice('INV-0999');

        $this->migrate();

        $allocation = DB::transaction(fn () => app(\App\Services\DocumentNumbering\NumberAllocator::class)
            ->reserve((int) $this->store->id, 'sales_invoice', '2026-12-01'));

        $this->assertSame(1000, $allocation->serial);
        $this->assertSame('INV/2026-27/1000', $allocation->number);

        $this->assertFalse((bool) DB::table('document_numbers')->where('serial', 1000)->value('legacy'));
    }

    public function test_each_document_type_is_migrated_from_its_own_ledger(): void
    {
        $this->invoice('INV-0005');

        DB::table('purchases')->insert([
            'store_id' => $this->store->id,
            'supplier_id' => DB::table('parties')->insertGetId([
                'store_id' => $this->store->id,
                'type' => 'supplier',
                'name' => 'Anand Distributors',
                'is_active' => true,
                'created_at' => now(),
                'updated_at' => now(),
            ]),
            'supplier_name' => 'Anand Distributors',
            'invoice_number' => 'BILL-412',
            'invoice_date' => '2026-10-05',
            'module_key' => 'purchase',
            'subtotal' => 100,
            'tax_total' => 0,
            'grand_total' => 100,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->migrate();

        $byType = DB::table('document_numbers')->where('store_id', $this->store->id)->get()->groupBy('doc_type');

        $this->assertSame('INV-0005', $byType['sales_invoice'][0]->number);
        $this->assertSame('purchase_bill', $byType['purchase_bill'][0]->doc_type);
        $this->assertSame('BILL-412', $byType['purchase_bill'][0]->number);
        $this->assertSame('2026-27', $byType['purchase_bill'][0]->financial_year);
        $this->assertSame('purchases', $byType['purchase_bill'][0]->document_table);

        $this->assertSame(
            413,
            (int) DB::table('document_sequences')->where('doc_type', 'purchase_bill')->value('next_number'),
        );
    }

    public function test_a_till_marker_number_is_counted_but_never_filed_as_a_book_number(): void
    {
        $this->invoice('OFFLINE-12');
        $this->invoice('INV-0030');

        $this->migrate();

        $this->assertSame(1, DB::table('document_numbers')->where('store_id', $this->store->id)->count());
        $this->assertSame('INV-0030', DB::table('document_numbers')->value('number'));
        $this->assertSame(31, (int) DB::table('document_sequences')->where('doc_type', 'sales_invoice')->value('next_number'));
    }

    public function test_the_proof_file_names_count_min_and_max_with_no_duplicates(): void
    {
        $this->invoice('INV-0002');
        $this->invoice('INV-0040');
        $this->invoice('INV-0009');

        $out = storage_path('migrate_proof.json');
        $this->migrate(['--out' => $out]);
        $this->assertFileExists($out);

        $proof = json_decode((string) file_get_contents($out), true);

        $this->assertSame((int) $this->store->id, $proof['store_id']);
        $this->assertTrue($proof['applied']);
        $this->assertSame(3, $proof['series'][0]['count']);
        $this->assertSame(2, $proof['series'][0]['min_serial']);
        $this->assertSame(40, $proof['series'][0]['max_serial']);
        $this->assertSame(0, $proof['series'][0]['duplicates']);
        $this->assertSame(41, $proof['series'][0]['next_number']);
        $this->assertSame('numbering:migrate', $proof['tool']);

        @unlink($out);
    }

    public function test_the_migration_is_idempotent(): void
    {
        $this->invoice('INV-0011');
        $this->invoice('INV-0012');

        $this->migrate();

        $registry = DB::table('document_numbers')->where('store_id', $this->store->id)->orderBy('id')->get();
        $sequences = DB::table('document_sequences')->where('store_id', $this->store->id)->orderBy('id')->get();
        $changes = DB::table('document_sequence_changes')->where('store_id', $this->store->id)->count();

        $this->migrate();

        $this->assertEquals(
            $registry->map(fn ($r) => (array) $r)->all(),
            DB::table('document_numbers')->where('store_id', $this->store->id)->orderBy('id')->get()->map(fn ($r) => (array) $r)->all(),
            'a second run files the same rows and no extras'
        );

        $this->assertEquals(
            $sequences->map(fn ($r) => (array) $r)->all(),
            DB::table('document_sequences')->where('store_id', $this->store->id)->orderBy('id')->get()->map(fn ($r) => (array) $r)->all(),
        );
        $this->assertSame($changes, DB::table('document_sequence_changes')->where('store_id', $this->store->id)->count());
    }

    public function test_the_default_run_plans_and_writes_nothing(): void
    {
        $this->invoice('INV-0050');

        $exit = Artisan::call('numbering:migrate', ['--store' => $this->store->id]);
        $output = (string) Artisan::output();

        $this->assertSame(0, $exit, $output);
        $this->assertSame(0, DB::table('document_numbers')->count());
        $this->assertSame(0, DB::table('document_sequences')->count());
        $this->assertStringContainsString('dry run', strtolower($output));
    }
}
