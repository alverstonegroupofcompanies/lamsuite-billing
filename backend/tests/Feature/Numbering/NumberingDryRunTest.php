<?php

namespace Tests\Feature\Numbering;

use App\Models\Counter;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T7.1 — the dry-run survey a store reads before it switches.
 *
 * `numbering:dry-run` answers one question for each series the store already
 * used: what is the highest number on file, and where would the server's
 * continuous series have to start so nothing is issued twice? A printed bill is
 * never renamed, so the survey must see every legacy source — the filed
 * documents, the blocks a counter still leased, and the numbers the new registry
 * already holds — and it must write nothing, because the operator runs it on a
 * live store.
 */
class NumberingDryRunTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Dry Run Store',
            'code' => 'DRY-01',
            'state_code' => '32',
            'is_active' => true,
        ]);

        DB::table('company_settings')->insert([
            'store_id' => $this->store->id,
            'key' => 'sequences',
            'value' => json_encode(['invoicePrefix' => 'INV', 'nextInvoiceNumber' => 1001]),
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function invoice(string $number, string $date = '2026-11-20', string $module = 'invoice'): int
    {
        return DB::table('invoices')->insertGetId([
            'store_id' => $this->store->id,
            'module_key' => $module,
            'invoice_number' => $number,
            'invoice_date' => $date,
            'grand_total' => 100,
            'status' => 'issued',
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    /** @return array<string, array> the sales_invoice rows of the report, keyed by financial year */
    private function report(): array
    {
        $rows = app(\App\Services\DocumentNumbering\LegacyNumberSurvey::class)->report((int) $this->store->id);

        return collect($rows)
            ->where('doc_type', 'sales_invoice')
            ->keyBy('financial_year')
            ->all();
    }

    public function test_it_names_the_highest_number_on_file_and_the_start_that_follows_it(): void
    {
        $this->invoice('INV-0007');
        $this->invoice('INV-0247');
        $this->invoice('INV-1001');

        $row = $this->report()['2026-27'];

        $this->assertSame(3, $row['documents']);
        $this->assertSame(1001, $row['highest_serial']);
        $this->assertSame(1002, $row['proposed_start']);
        $this->assertSame('INV/2026-27/', $row['prefix']);
        $this->assertSame([], $row['duplicates']);
    }

    public function test_a_number_two_documents_share_is_named_and_the_command_refuses(): void
    {
        $first = $this->invoice('INV-0300');
        $second = $this->invoice('INV-0300');
        $this->invoice('INV-0301');

        $row = $this->report()['2026-27'];

        $this->assertCount(1, $row['duplicates']);
        $this->assertSame('INV-0300', $row['duplicates'][0]['number']);
        $this->assertEqualsCanonicalizing([$first, $second], $row['duplicates'][0]['ids']);

        $exit = $this->artisan('numbering:dry-run', ['--store' => $this->store->id])->run();
        $this->assertSame(1, $exit, 'a duplicate number blocks the switch');
    }

    public function test_each_financial_year_is_surveyed_on_its_own(): void
    {
        $this->invoice('INV-0050', '2026-03-31');
        $this->invoice('INV-0060', '2026-04-01');

        $rows = $this->report();

        $this->assertArrayHasKey('2025-26', $rows);
        $this->assertArrayHasKey('2026-27', $rows);
        $this->assertSame(50, $rows['2025-26']['highest_serial']);
        $this->assertSame(51, $rows['2025-26']['proposed_start']);
        $this->assertSame(60, $rows['2026-27']['highest_serial']);
    }

    public function test_a_block_a_counter_leased_lifts_the_start_even_though_no_bill_used_it(): void
    {
        $this->invoice('INV-0010');

        $counter = Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Counter 1',
        ]);

        DB::table('counter_sequences')->insert([
            'store_id' => $this->store->id,
            'counter_id' => $counter->id,
            'doc_type' => 'invoice',
            'financial_year' => '2026-27',
            'prefix' => 'INV',
            'next_number' => 400,
            'range_start' => 351,
            'range_end' => 400,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $row = $this->report()['2026-27'];

        $this->assertSame(10, $row['highest_serial']);
        $this->assertSame(400, $row['leased_ahead']);
        $this->assertSame(401, $row['proposed_start'], 'a number a till may still print is not reissued');
    }

    public function test_a_number_with_no_digits_is_reported_rather_than_guessed(): void
    {
        $this->invoice('CASH SALE');
        $this->invoice('INV-0021');

        $row = $this->report()['2026-27'];

        $this->assertSame(2, $row['documents']);
        $this->assertSame(1, $row['unnumbered']);
        $this->assertSame(21, $row['highest_serial']);
    }

    public function test_the_survey_writes_nothing(): void
    {
        $this->invoice('INV-0005');
        $this->invoice('PUR-0009', '2026-11-01');

        $before = [
            DB::table('document_sequences')->count(),
            DB::table('document_numbers')->count(),
            DB::table('document_sequence_changes')->count(),
            DB::table('invoices')->count(),
        ];

        $this->artisan('numbering:dry-run', ['--store' => $this->store->id, '--json' => true])->assertExitCode(0);

        $after = [
            DB::table('document_sequences')->count(),
            DB::table('document_numbers')->count(),
            DB::table('document_sequence_changes')->count(),
            DB::table('invoices')->count(),
        ];

        $this->assertSame($before, $after);
    }

    public function test_the_json_answer_carries_the_same_rows_as_the_service(): void
    {
        $this->invoice('INV-0009');

        $out = storage_path('dry_run_report.json');
        $this->artisan('numbering:dry-run', ['--store' => $this->store->id, '--out' => $out])->assertExitCode(0);

        $this->assertFileExists($out);
        $payload = json_decode((string) file_get_contents($out), true);

        $this->assertSame((int) $this->store->id, $payload['store_id']);
        $this->assertSame(1, count($payload['series']));
        $this->assertSame(9, $payload['series'][0]['highest_serial']);
        $this->assertSame(10, $payload['series'][0]['proposed_start']);
        $this->assertFalse($payload['wrote']);

        @unlink($out);
    }
}
