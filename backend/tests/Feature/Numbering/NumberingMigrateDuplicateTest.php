<?php

namespace Tests\Feature\Numbering;

use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T7.2 — a store with two documents on one number cannot switch.
 *
 * The server may only take over a series it can prove is unique. If the legacy
 * book has a number twice, the whole store is refused: no registry rows, no
 * sequence, no partial switch that would leave the till mid-handover. The rows in
 * conflict are listed so the owner can reconcile them, and the other stores in the
 * same run keep going.
 */
class NumberingMigrateDuplicateTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Clash Store',
            'code' => 'MIGD-01',
            'state_code' => '32',
            'is_active' => true,
        ]);
    }

    private function invoice(string $number, int $storeId, string $date = '2026-11-20'): int
    {
        return DB::table('invoices')->insertGetId([
            'store_id' => $storeId,
            'module_key' => 'invoice',
            'invoice_number' => $number,
            'invoice_date' => $date,
            'grand_total' => 100,
            'status' => 'issued',
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    /** @return array{document_numbers:int, document_sequences:int, document_sequence_changes:int, invoices:int} */
    private function footprint(int $storeId): array
    {
        return [
            'document_numbers' => DB::table('document_numbers')->where('store_id', $storeId)->count(),
            'document_sequences' => DB::table('document_sequences')->where('store_id', $storeId)->count(),
            'document_sequence_changes' => DB::table('document_sequence_changes')->where('store_id', $storeId)->count(),
            'invoices' => DB::table('invoices')->where('store_id', $storeId)->count(),
        ];
    }

    public function test_a_number_two_documents_share_aborts_the_store_and_lists_both_rows(): void
    {
        $first = $this->invoice('INV-0300', $this->store->id);
        $second = $this->invoice('INV-0300', $this->store->id);
        $this->invoice('INV-0301', $this->store->id);

        $before = $this->footprint((int) $this->store->id);

        $exit = Artisan::call('numbering:migrate', ['--store' => $this->store->id, '--dry-run' => 'false']);
        $output = (string) Artisan::output();

        $this->assertSame(1, $exit, 'a clash refuses the switch');
        $this->assertStringContainsString('INV-0300', $output);
        $this->assertStringContainsString((string) $first, $output);
        $this->assertStringContainsString((string) $second, $output);
        $this->assertSame($before, $this->footprint((int) $this->store->id), 'the store is untouched');
    }

    public function test_two_writings_of_one_serial_are_also_a_clash(): void
    {
        $this->invoice('INV-0300', $this->store->id);
        $this->invoice('INV-300', $this->store->id);

        $exit = Artisan::call('numbering:migrate', ['--store' => $this->store->id, '--dry-run' => 'false']);

        $this->assertSame(1, $exit, 'both would land on serial 300');
        $this->assertStringContainsString('300', (string) Artisan::output());
        $this->assertSame(0, DB::table('document_numbers')->where('store_id', $this->store->id)->count());
    }

    public function test_the_clash_is_per_financial_year_not_per_store(): void
    {
        $this->invoice('INV-0300', $this->store->id, '2026-03-10');
        $this->invoice('INV-0300', $this->store->id, '2026-11-10');

        $this->assertSame(0, Artisan::call('numbering:migrate', ['--store' => $this->store->id, '--dry-run' => 'false']), (string) Artisan::output());

        $years = DB::table('document_numbers')
            ->where('store_id', $this->store->id)
            ->pluck('financial_year')
            ->sort()
            ->values()
            ->all();

        $this->assertSame(['2025-26', '2026-27'], $years, 'one number in two years is two documents');
    }

    public function test_a_partial_registry_written_before_a_crash_is_made_whole_by_the_retry(): void
    {
        $this->invoice('INV-0400', $this->store->id);
        $this->invoice('INV-0401', $this->store->id);

        DB::table('document_sequences')->insert([
            'store_id' => $this->store->id,
            'doc_type' => 'sales_invoice',
            'financial_year' => '2026-27',
            'prefix' => 'INV/2026-27/',
            'padding' => 4,
            'pad_zeros' => true,
            'start_number' => 402,
            'next_number' => 402,
            'version' => 0,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->assertSame(0, Artisan::call('numbering:migrate', ['--store' => $this->store->id, '--dry-run' => 'false']), (string) Artisan::output());

        $this->assertSame(2, DB::table('document_numbers')->where('store_id', $this->store->id)->count());
        $this->assertSame(402, (int) DB::table('document_sequences')->where('doc_type', 'sales_invoice')->value('next_number'));
    }

    public function test_a_store_that_clashed_leaves_the_other_stores_in_the_run_migrated(): void
    {
        $clean = Store::create(['name' => 'Clean Store', 'code' => 'MIGD-02', 'is_active' => true]);

        $this->invoice('INV-0100', $clean->id);
        $this->invoice('INV-0200', $this->store->id);
        $this->invoice('INV-0200', $this->store->id);

        $before = $this->footprint((int) $this->store->id);

        $exit = Artisan::call('numbering:migrate', ['--dry-run' => 'false']);

        $this->assertSame(1, $exit, 'the run reports the blocked store');
        $this->assertStringContainsString((string) $this->store->id, (string) Artisan::output());
        $this->assertSame($before, $this->footprint((int) $this->store->id));
        $this->assertSame(1, $this->footprint((int) $clean->id)['document_numbers'], 'the clean store still switched');
    }
}
