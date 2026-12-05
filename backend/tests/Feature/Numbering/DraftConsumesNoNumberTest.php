<?php

namespace Tests\Feature\Numbering;

use App\Models\DocumentDraft;
use App\Models\Store;
use App\Services\DocumentNumbering\NumberAllocator;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** DOC-003: drafts, holds and previews never take a number. */
class DraftConsumesNoNumberTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Draft Store',
            'code' => 'DR-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
        ]);
    }

    public function test_a_draft_creates_no_sequence_and_no_number(): void
    {
        DocumentDraft::create([
            'id' => (string) \Illuminate\Support\Str::uuid(),
            'store_id' => $this->store->id,
            'kind' => 'sales_invoice',
            'payload' => ['items' => [['product_id' => 1, 'qty' => 1]]],
            'version' => 1,
            'expires_at' => now()->addDays(7),
        ]);

        $this->assertSame(0, DB::table('document_sequences')->count());
        $this->assertSame(0, DB::table('document_numbers')->count());
    }

    public function test_the_first_real_document_still_starts_at_one_after_drafts(): void
    {
        foreach (range(1, 3) as $ignored) {
            DocumentDraft::create([
                'id' => (string) \Illuminate\Support\Str::uuid(),
                'store_id' => $this->store->id,
                'kind' => 'sales_invoice',
                'payload' => ['items' => []],
                'version' => 1,
            ]);
        }

        $allocation = DB::transaction(
            fn () => app(NumberAllocator::class)->reserve($this->store->id, 'sales_invoice', '2026-05-10')
        );

        $this->assertSame('INV/2026-27/0001', $allocation->number);
    }
}
