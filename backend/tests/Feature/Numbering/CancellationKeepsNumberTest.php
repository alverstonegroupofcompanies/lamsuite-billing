<?php

namespace Tests\Feature\Numbering;

use App\Models\Store;
use App\Services\DocumentNumbering\GapReporter;
use App\Services\DocumentNumbering\NumberAllocator;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** DOC-008: a cancelled document keeps its number; the serial is never reused. */
class CancellationKeepsNumberTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Cancel Store',
            'code' => 'CN-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
        ]);
    }

    public function test_cancelling_flips_the_status_and_the_series_moves_on(): void
    {
        $allocator = app(NumberAllocator::class);

        $first = DB::transaction(fn () => $allocator->reserve($this->store->id, 'sales_invoice', '2026-05-10'));
        $allocator->attach($first, 'invoices', 1);

        $allocator->cancel($this->store->id, 'sales_invoice', $first->financialYear, $first->number);

        $row = DB::table('document_numbers')->where('number', $first->number)->first();
        $this->assertSame('cancelled', $row->status);

        $next = DB::transaction(fn () => $allocator->reserve($this->store->id, 'sales_invoice', '2026-05-10'));
        $this->assertSame('INV/2026-27/0002', $next->number);
    }

    public function test_a_cancelled_serial_is_not_a_gap(): void
    {
        $allocator = app(NumberAllocator::class);

        $first = DB::transaction(fn () => $allocator->reserve($this->store->id, 'sales_invoice', '2026-05-10'));
        $allocator->attach($first, 'invoices', 1);
        $allocator->cancel($this->store->id, 'sales_invoice', $first->financialYear, $first->number);

        $report = app(GapReporter::class)->report($this->store->id);

        $this->assertCount(1, $report);
        $this->assertSame([], $report[0]['missing']);
        $this->assertSame(1, $report[0]['cancelled']);
        $this->assertTrue($report[0]['duplicate_free']);
    }

    public function test_a_cancelled_number_cannot_be_issued_again(): void
    {
        $allocator = app(NumberAllocator::class);
        $first = DB::transaction(fn () => $allocator->reserve($this->store->id, 'sales_invoice', '2026-05-10'));
        $allocator->cancel($this->store->id, 'sales_invoice', $first->financialYear, $first->number);

        $all = DB::table('document_numbers')->pluck('number')->all();
        $this->assertSame([$first->number], $all);
    }
}
