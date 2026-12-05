<?php

namespace Tests\Feature\Numbering;

use App\Exceptions\BusinessRuleException;
use App\Models\CompanySetting;
use App\Models\Store;
use App\Services\DocumentNumbering\NumberAllocator;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** DOC-001 / DOC-002 / DOC-005: one store sequence, allocated in a transaction. */
class NumberAllocationTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Metro Superstore',
            'code' => 'METRO-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
            'store_type' => 'pharmacy',
        ]);
    }

    private function allocate(string $date = '2026-05-10', string $type = 'sales_invoice'): \App\Services\DocumentNumbering\Allocation
    {
        return DB::transaction(fn () => app(NumberAllocator::class)->reserve($this->store->id, $type, $date));
    }

    public function test_first_invoice_takes_the_first_number_and_locks_the_series(): void
    {
        $allocation = $this->allocate();

        $this->assertSame('INV/2026-27/0001', $allocation->number);
        $this->assertSame(1, $allocation->serial);
        $this->assertSame('2026-27', $allocation->financialYear);

        $sequence = DB::table('document_sequences')->first();
        $this->assertNotNull($sequence->locked_at);
        $this->assertSame(2, (int) $sequence->next_number);
        $this->assertSame('INV/2026-27/', $sequence->prefix);
    }

    public function test_numbers_advance_one_by_one(): void
    {
        $this->assertSame('INV/2026-27/0001', $this->allocate()->number);
        $this->assertSame('INV/2026-27/0002', $this->allocate()->number);
        $this->assertSame('INV/2026-27/0003', $this->allocate()->number);
    }

    public function test_attach_points_the_registry_at_the_document(): void
    {
        $allocation = $this->allocate();
        app(NumberAllocator::class)->attach($allocation, 'invoices', 77);

        $row = DB::table('document_numbers')->first();
        $this->assertSame('invoices', $row->document_table);
        $this->assertSame(77, (int) $row->document_id);
        $this->assertSame('issued', $row->status);
    }

    public function test_store_settings_control_prefix_padding_and_start(): void
    {
        CompanySetting::create([
            'store_id' => $this->store->id,
            'key' => 'numbering',
            'value' => [
                'series' => [
                    'sales_invoice' => ['prefix' => 'B/{FY}/', 'padding' => 3, 'pad_zeros' => true, 'start' => 500],
                ],
            ],
        ]);

        $allocation = $this->allocate();

        $this->assertSame('B/2026-27/500', $allocation->number);
        $this->assertSame(500, $allocation->serial);
    }

    public function test_unknown_document_type_is_refused(): void
    {
        try {
            $this->allocate('2026-05-10', 'spaceship');
            $this->fail('An unknown document type should have been refused.');
        } catch (BusinessRuleException $e) {
            $this->assertSame('UNKNOWN_DOCUMENT_TYPE', $e->errorCode);
            $this->assertSame('DOC-001', $e->rule);
        }
    }

    public function test_a_prefix_that_cannot_fit_is_refused_before_the_number_is_issued(): void
    {
        CompanySetting::create([
            'store_id' => $this->store->id,
            'key' => 'numbering',
            'value' => [
                'series' => [
                    'sales_invoice' => ['prefix' => 'A-VERY-LONG-INVOICE-{FY}-', 'padding' => 4, 'pad_zeros' => true, 'start' => 1],
                ],
            ],
        ]);

        try {
            $this->allocate();
            $this->fail('An over-long prefix should have been refused.');
        } catch (BusinessRuleException $e) {
            $this->assertSame('NUMBER_FORMAT_EXCEEDS_LIMIT', $e->errorCode);
        }

        $this->assertSame(0, DB::table('document_numbers')->count());
    }

    public function test_aliases_resolve_to_the_canonical_series(): void
    {
        $allocation = $this->allocate('2026-05-10', 'credit_note');

        $this->assertSame('sales_return', $allocation->docType);
        $this->assertSame('CN/2026-27/0001', $allocation->number);
    }
}
