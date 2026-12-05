<?php

namespace Tests\Feature\Numbering;

use App\Models\Store;
use App\Services\DocumentNumbering\NumberAllocator;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** DOC-010: two stores never share a sequence. */
class StoreIsolationNumberingTest extends TestCase
{
    use RefreshDatabase;

    public function test_two_stores_start_at_their_own_first_number(): void
    {
        $first = Store::create(['name' => 'Store A', 'code' => 'A', 'state_code' => '32', 'is_active' => true, 'version' => 1]);
        $second = Store::create(['name' => 'Store B', 'code' => 'B', 'state_code' => '32', 'is_active' => true, 'version' => 1]);

        $a = DB::transaction(fn () => app(NumberAllocator::class)->reserve($first->id, 'sales_invoice', '2026-05-10'));
        $b = DB::transaction(fn () => app(NumberAllocator::class)->reserve($second->id, 'sales_invoice', '2026-05-10'));

        $this->assertSame(1, $a->serial);
        $this->assertSame(1, $b->serial);

        $secondA = DB::transaction(fn () => app(NumberAllocator::class)->reserve($first->id, 'sales_invoice', '2026-05-10'));
        $this->assertSame(2, $secondA->serial);
        $this->assertSame(2, (int) DB::table('document_sequences')->where('store_id', $second->id)->value('next_number'));
    }
}
