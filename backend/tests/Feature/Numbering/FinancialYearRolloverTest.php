<?php

namespace Tests\Feature\Numbering;

use App\Exceptions\BusinessRuleException;
use App\Models\CompanySetting;
use App\Models\FinancialYear;
use App\Models\Store;
use App\Services\DocumentNumbering\NumberAllocator;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** DOC-006: the serial restarts with the financial year, default 1 April. */
class FinancialYearRolloverTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'FY Store',
            'code' => 'FY-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
        ]);
    }

    private function allocate(string $date): \App\Services\DocumentNumbering\Allocation
    {
        return DB::transaction(fn () => app(NumberAllocator::class)->reserve($this->store->id, 'sales_invoice', $date));
    }

    public function test_a_march_document_belongs_to_the_previous_year(): void
    {
        $allocation = $this->allocate('2026-03-31');

        $this->assertSame('2025-26', $allocation->financialYear);
        $this->assertSame('INV/2025-26/0001', $allocation->number);
    }

    public function test_april_first_starts_the_new_series_at_one(): void
    {
        $this->assertSame('INV/2025-26/0001', $this->allocate('2026-03-31')->number);

        $april = $this->allocate('2026-04-01');

        $this->assertSame('2026-27', $april->financialYear);
        $this->assertSame('INV/2026-27/0001', $april->number);
        $this->assertSame(1, $april->serial);
    }

    public function test_a_store_can_start_its_year_in_january(): void
    {
        CompanySetting::create([
            'store_id' => $this->store->id,
            'key' => 'numbering',
            'value' => ['financial_year_start' => '01-01'],
        ]);

        $december = $this->allocate('2025-12-31');
        $january = $this->allocate('2026-01-01');

        $this->assertSame('2025-26', $december->financialYear);
        $this->assertSame('2026-27', $january->financialYear);
    }

    public function test_a_locked_year_refuses_the_document(): void
    {
        FinancialYear::create([
            'store_id' => $this->store->id,
            'year_code' => '2026-2027',
            'start_date' => '2026-04-01',
            'end_date' => '2027-03-31',
            'is_locked' => true,
        ]);

        try {
            $this->allocate('2026-05-10');
            $this->fail('A locked financial year should refuse the document.');
        } catch (BusinessRuleException $e) {
            $this->assertSame('FINANCIAL_YEAR_LOCKED', $e->errorCode);
            $this->assertSame('DOC-006', $e->rule);
        }

        $this->assertSame(0, DB::table('document_numbers')->count());
    }

    public function test_an_explicit_financial_year_row_decides_the_code_even_with_an_odd_start(): void
    {
        FinancialYear::create([
            'store_id' => $this->store->id,
            'year_code' => '2026-2027',
            'start_date' => '2026-01-01',
            'end_date' => '2026-12-31',
            'is_locked' => false,
        ]);

        $this->assertSame('2026-27', $this->allocate('2026-01-05')->financialYear);
    }
}
