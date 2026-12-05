<?php

namespace Tests\Feature\Numbering;

use App\Models\Store;
use App\Services\DocumentNumbering\GapReporter;
use App\Services\DocumentNumbering\NumberAllocator;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** DOC-009: the report names holes and unattached numbers, and the command exits non-zero. */
class GapDetectionTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Gap Store',
            'code' => 'GP-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
        ]);
    }

    private function allocate(): \App\Services\DocumentNumbering\Allocation
    {
        return DB::transaction(
            fn () => app(NumberAllocator::class)->reserve($this->store->id, 'sales_invoice', '2026-05-10')
        );
    }

    public function test_an_attached_series_has_no_holes(): void
    {
        $allocator = app(NumberAllocator::class);
        $allocation = $this->allocate();
        $allocator->attach($allocation, 'invoices', 10);

        $report = app(GapReporter::class)->report($this->store->id);

        $this->assertSame([], $report[0]['missing']);
        $this->assertSame([], $report[0]['unattached']);
        $this->artisan('numbering:gaps', ['--store' => $this->store->id])->assertExitCode(0);
    }

    public function test_a_number_with_no_document_is_reported_as_unattached(): void
    {
        $this->allocate();
        $this->allocate();

        $report = app(GapReporter::class)->report($this->store->id);

        $this->assertSame([1, 2], $report[0]['unattached']);
        $this->artisan('numbering:gaps', ['--store' => $this->store->id])->assertExitCode(1);
    }

    public function test_a_missing_registry_row_is_reported_and_fails_the_command(): void
    {
        $this->allocate();
        $second = $this->allocate();

        DB::table('document_numbers')->where('serial', 1)->delete();

        $report = app(GapReporter::class)->report($this->store->id);

        $this->assertSame([1], $report[0]['missing']);
        $this->artisan('numbering:gaps', ['--store' => $this->store->id])->assertExitCode(1);
        $this->assertSame('INV/2026-27/0002', $second->number);
    }

    public function test_the_command_reports_json(): void
    {
        $this->allocate();

        $this->artisan('numbering:gaps', ['--store' => $this->store->id, '--json' => true])
            ->expectsOutputToContain('sales_invoice')
            ->assertExitCode(1);
    }
}
