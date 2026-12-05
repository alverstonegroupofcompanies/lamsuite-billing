<?php

namespace Tests\Feature\Numbering;

use App\Models\Store;
use App\Services\DocumentNumbering\NumberAllocator;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use RuntimeException;
use Tests\TestCase;

/** DOC-002: a failed or killed save consumes no serial. */
class NumberRollbackTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Rollback Store',
            'code' => 'ROLL-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
            'store_type' => 'pharmacy',
        ]);
    }

    public function test_a_failure_after_the_increment_rolls_the_number_back(): void
    {
        try {
            DB::transaction(function () {
                app(NumberAllocator::class)->reserve($this->store->id, 'sales_invoice', '2026-05-10');
                throw new RuntimeException('document insert failed');
            });
        } catch (RuntimeException) {
            // expected
        }

        $this->assertSame(0, DB::table('document_numbers')->count());

        $sequence = DB::table('document_sequences')->first();
        $this->assertTrue(
            $sequence === null || (int) $sequence->next_number === 1,
            'The sequence must not advance past its start.'
        );
        $this->assertTrue(
            $sequence === null || $sequence->locked_at === null,
            'A rolled-back series must stay unlocked.'
        );
    }

    public function test_the_next_document_after_a_rollback_takes_the_free_number(): void
    {
        try {
            DB::transaction(function () {
                app(NumberAllocator::class)->reserve($this->store->id, 'sales_invoice', '2026-05-10');
                throw new RuntimeException('document insert failed');
            });
        } catch (RuntimeException) {
            // expected
        }

        $allocation = DB::transaction(
            fn () => app(NumberAllocator::class)->reserve($this->store->id, 'sales_invoice', '2026-05-10')
        );

        $this->assertSame('INV/2026-27/0001', $allocation->number);
    }
}
