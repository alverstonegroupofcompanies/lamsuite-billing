<?php

namespace Tests\Feature\Numbering;

use App\Models\CompanySetting;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\StockAdjustmentDocument;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * DOC-001/DOC-003: an adjustment that takes effect draws a number from the
 * store's stock_adjustment series; one still waiting for approval, and one
 * that is rejected, never does.
 */
class AdjustmentNumberingTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private User $owner;
    private Product $product;
    private ProductBatch $batch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Adjustment Number Store',
            'code' => 'ADJ-N1',
            'store_type' => 'pharmacy',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->owner = User::create([
            'name' => 'Adjustment Number Owner',
            'email' => 'adj-number@example.in',
            'password' => bcrypt('secret-pass'),
            'role' => 'store_owner',
            'store_id' => $this->store->id,
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Adjustment Number Tablet',
            'barcode' => '890000000960',
            'mrp' => 40,
            'sel_rate' => 36,
            'gst_percent' => 12,
            'current_stock' => 50,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'AN-1',
            'expiry_date' => '2029-01-31',
            'stock_qty' => 50,
            'mrp' => 40,
            'selling_rate' => 36,
            'purchase_rate' => 30,
        ]);

        Sanctum::actingAs($this->owner);
    }

    private function adjustment(int $qty, array $overrides = []): array
    {
        return array_merge([
            'store_id' => $this->store->id,
            'document_id' => 'adj_num_' . uniqid(),
            'mode' => 'adjustment',
            'notes' => 'Numbering audit',
            'lines' => [[
                'product_id' => $this->product->id,
                'batch_id' => $this->batch->id,
                'adjustment_qty' => $qty,
                'reason' => 'Found Stock',
            ]],
        ], $overrides);
    }

    public function test_a_posted_adjustment_carries_the_store_series_number(): void
    {
        $res = $this->postJson('/api/stock/adjustments', $this->adjustment(2))->assertCreated();

        $number = (string) $res->json('document_number');
        $this->assertMatchesRegularExpression('#^ADJ/\d{4}-\d{2}/0001$#', $number);

        $document = StockAdjustmentDocument::firstOrFail();
        $this->assertSame($number, $document->document_number);

        $registry = DB::table('document_numbers')
            ->where('store_id', $this->store->id)
            ->where('doc_type', 'stock_adjustment')
            ->where('serial', 1)
            ->first();

        $this->assertNotNull($registry);
        $this->assertSame('issued', $registry->status);
        $this->assertSame($number, $registry->number);
        $this->assertSame('stock_adjustment_documents', $registry->document_table);
        $this->assertSame($document->id, (int) $registry->document_id);
    }

    public function test_a_document_waiting_for_approval_has_no_number_until_it_is_approved(): void
    {
        CompanySetting::create([
            'store_id' => $this->store->id,
            'key' => 'stock_adjustment_policy',
            'value' => ['approval_threshold_qty' => 4],
        ]);

        $res = $this->postJson('/api/stock/adjustments', $this->adjustment(5))->assertCreated();
        $this->assertSame('pending_approval', $res->json('status'));
        $this->assertNull($res->json('document_number'));

        $document = StockAdjustmentDocument::firstOrFail();
        $this->assertNull($document->document_number);
        $this->assertSame(0, DB::table('document_numbers')->where('store_id', $this->store->id)->count());

        $approve = $this->postJson("/api/admin/stock-adjustments/{$document->id}/approve")->assertOk();
        $this->assertSame('approved', $approve->json('document.status'));

        $number = (string) $approve->json('document.document_number');
        $this->assertMatchesRegularExpression('#^ADJ/\d{4}-\d{2}/0001$#', $number);

        $registry = DB::table('document_numbers')
            ->where('store_id', $this->store->id)
            ->where('doc_type', 'stock_adjustment')
            ->where('serial', 1)
            ->first();
        $this->assertNotNull($registry);
        $this->assertSame($document->id, (int) $registry->document_id);
    }

    public function test_a_rejected_document_never_consumes_a_number(): void
    {
        CompanySetting::create([
            'store_id' => $this->store->id,
            'key' => 'stock_adjustment_policy',
            'value' => ['approval_threshold_qty' => 4],
        ]);

        $this->postJson('/api/stock/adjustments', $this->adjustment(5))->assertCreated();
        $rejected = StockAdjustmentDocument::firstOrFail();

        $this->postJson("/api/admin/stock-adjustments/{$rejected->id}/reject", ['reason' => 'Not a real loss'])
            ->assertOk()
            ->assertJsonPath('document.status', 'rejected');

        $this->assertNull($rejected->fresh()->document_number);
        $this->assertSame(0, DB::table('document_numbers')->where('store_id', $this->store->id)->count());

        $res = $this->postJson('/api/stock/adjustments', $this->adjustment(1))->assertCreated();
        $this->assertMatchesRegularExpression('#^ADJ/\d{4}-\d{2}/0001$#', (string) $res->json('document_number'));
    }
}
