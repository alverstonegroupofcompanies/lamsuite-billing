<?php

namespace Tests\Feature\Returns;

use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Purchase;
use App\Models\PurchaseItem;
use App\Models\StockLedgerEntry;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T2.5 — the counter's purchase-return door: goods go back, the supplier's
 * payable shrinks, and the note takes the store's purchase_return series (DOC-001).
 */
class PurchaseReturnDoorTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Party $supplier;
    private Product $product;
    private ProductBatch $batch;
    private Purchase $bill;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Return Door Store',
            'code' => 'RTN-01',
            'state_code' => '32',
            'gst_type' => 'regular',
            'tax_mode' => 'exclusive',
            'is_active' => true,
        ]);

        $this->supplier = Party::create([
            'store_id' => $this->store->id,
            'type' => 'supplier',
            'name' => 'Door Supplier',
            'opening_balance' => 0,
            'current_balance' => 560,
            'is_active' => true,
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Return Door Tablet',
            'barcode' => '890000000970',
            'mrp' => 60,
            'sel_rate' => 50,
            'gst_percent' => 12,
            'current_stock' => 10,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'RD-1',
            'expiry_date' => '2028-12-31',
            'stock_qty' => 10,
            'purchase_rate' => 50,
            'mrp' => 60,
            'selling_rate' => 50,
        ]);

        $this->bill = Purchase::create([
            'store_id' => $this->store->id,
            'supplier_id' => $this->supplier->id,
            'supplier_name' => $this->supplier->name,
            'document_number' => 'PUR/2627/000001',
            'invoice_number' => 'SUP-BILL-101',
            'supplier_invoice_no' => 'SUP-BILL-101',
            'invoice_date' => now()->toDateString(),
            'module_key' => 'purchase',
            'subtotal' => 500,
            'tax_total' => 60,
            'cgst_total' => 30,
            'sgst_total' => 30,
            'grand_total' => 560,
            'status' => 'received',
        ]);

        PurchaseItem::create([
            'purchase_id' => $this->bill->id,
            'product_id' => $this->product->id,
            'product_name' => $this->product->name,
            'batch_no' => 'RD-1',
            'expiry_date' => '2028-12-31',
            'qty' => 10,
            'units_per_pack' => 1,
            'purchase_rate' => 50,
            'gst_percent' => 12,
            'taxable_amount' => 500,
            'tax_amount' => 60,
            'total_amount' => 560,
        ]);
    }

    private function returnPayload(array $overrides = []): array
    {
        return array_merge([
            'original_purchase_id' => $this->bill->id,
            'notes' => 'Damaged in transit',
            'items' => [[
                'product_id' => $this->product->id,
                'batch_no' => 'RD-1',
                'qty' => 2,
                'purchase_rate' => 50,
                'gst_percent' => 12,
            ]],
        ], $overrides);
    }

    public function test_sending_the_whole_bill_back_gives_back_its_round_off_too(): void
    {
        $this->bill->update(['round_off' => -0.09, 'grand_total' => 559.91]);
        $payload = $this->returnPayload();
        $payload['items'][0]['qty'] = 10;

        $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/returns/purchase', $payload)->assertCreated();

        $note = Purchase::where('module_key', 'purchase_return')->firstOrFail();
        $this->assertEquals(559.91, (float) $note->grand_total);
        $this->assertEquals(-0.09, (float) $note->round_off);
    }

    public function test_a_return_takes_the_series_number_and_moves_stock_and_payable(): void
    {
        $res = $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/returns/purchase', $this->returnPayload())
            ->assertCreated();

        $this->assertMatchesRegularExpression('#^PRN/\d{4}/000001$#', (string) $res->json('return_number'));

        $note = Purchase::where('module_key', 'purchase_return')->firstOrFail();
        $this->assertSame($res->json('return_number'), $note->invoice_number);
        $this->assertEquals(112, (float) $note->grand_total);

        $this->assertSame(8.0, (float) $this->batch->fresh()->stock_qty);
        $this->assertSame(8.0, (float) $this->product->fresh()->current_stock);

        $this->assertSame(448.0, (float) $this->supplier->fresh()->current_balance);

        $ledger = StockLedgerEntry::where('reference_type', 'PURCHASE_RETURN')
            ->where('reference_id', (string) $note->id)
            ->first();
        $this->assertNotNull($ledger);
        $this->assertSame('PURCHASE_RETURN', $ledger->event_type);
        $this->assertEquals(-2, (float) $ledger->qty_delta);

        $registry = DB::table('document_numbers')
            ->where('store_id', $this->store->id)
            ->where('doc_type', 'purchase_return')
            ->where('serial', 1)
            ->first();
        $this->assertNotNull($registry);
        $this->assertSame('purchases', $registry->document_table);
        $this->assertSame($note->id, (int) $registry->document_id);
        $this->assertStringContainsString($this->bill->invoice_number, (string) $note->notes);
    }

    public function test_the_next_return_takes_the_next_number(): void
    {
        $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/returns/purchase', $this->returnPayload())->assertCreated();

        $second = $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/returns/purchase', $this->returnPayload([
                'items' => [[
                    'product_id' => $this->product->id,
                    'batch_no' => 'RD-1',
                    'qty' => 1,
                    'purchase_rate' => 50,
                    'gst_percent' => 12,
                ]],
            ]))
            ->assertCreated();

        $this->assertMatchesRegularExpression('#^PRN/\d{4}/000002$#', (string) $second->json('return_number'));
    }

    public function test_an_unknown_original_bill_is_refused(): void
    {
        $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/returns/purchase', $this->returnPayload(['original_purchase_id' => 999999]))
            ->assertStatus(404)
            ->assertJsonPath('error', 'ORIGINAL_PURCHASE_NOT_FOUND');

        $this->assertSame(0, Purchase::where('module_key', 'purchase_return')->count());
        $this->assertSame(0, DB::table('document_numbers')->where('store_id', $this->store->id)->count());
    }

    public function test_returning_more_than_is_on_hand_is_refused_and_consumes_no_number(): void
    {
        $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/returns/purchase', $this->returnPayload([
                'items' => [[
                    'product_id' => $this->product->id,
                    'batch_no' => 'RD-1',
                    'qty' => 99,
                    'purchase_rate' => 50,
                    'gst_percent' => 12,
                ]],
            ]))
            ->assertStatus(422);

        $this->assertSame(0, Purchase::where('module_key', 'purchase_return')->count());
        $this->assertSame(0, DB::table('document_numbers')->where('store_id', $this->store->id)->count());

        // The shelf is untouched and the next real note still takes 0001.
        $this->assertSame(10.0, (float) $this->batch->fresh()->stock_qty);
        $next = $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/returns/purchase', $this->returnPayload())
            ->assertCreated();
        $this->assertMatchesRegularExpression('#^PRN/\d{4}/000001$#', (string) $next->json('return_number'));
    }

    public function test_a_till_retry_with_the_same_external_id_returns_the_same_note(): void
    {
        $first = $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/returns/purchase', $this->returnPayload(['external_id' => 'pr_till_1']))
            ->assertCreated();

        $second = $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/returns/purchase', $this->returnPayload(['external_id' => 'pr_till_1']))
            ->assertOk()
            ->assertJson(['success' => true, 'replayed' => true]);

        $this->assertSame($first->json('return_number'), $second->json('return_number'));
        $this->assertSame(1, Purchase::where('module_key', 'purchase_return')->count());
        // One note moved the units once.
        $this->assertSame(8.0, (float) $this->batch->fresh()->stock_qty);
        $this->assertSame(448.0, (float) $this->supplier->fresh()->current_balance);
    }

    public function test_voiding_a_debit_note_gives_back_its_units_payable_and_number(): void
    {
        $created = $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/returns/purchase', $this->returnPayload(['external_id' => 'pr_till_2']))
            ->assertCreated();

        $number = $created->json('return_number');
        $id = $created->json('purchase_return.id');

        $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson("/api/returns/purchase/{$id}/cancel", ['reason' => 'Wrong batch'])
            ->assertOk()
            ->assertJson(['success' => true]);
        // A second void of the same note is an answer, not a second reversal.
        $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson("/api/returns/purchase/{$id}/cancel", ['reason' => 'Wrong batch'])
            ->assertOk();

        $note = Purchase::findOrFail($id);
        $this->assertSame('cancelled', $note->status);
        $this->assertSame($number, $note->invoice_number, 'a void never renumbers the note');
        $this->assertSame('Wrong batch', $note->cancel_reason);

        $this->assertSame(10.0, (float) $this->batch->fresh()->stock_qty);
        $this->assertSame(10.0, (float) $this->product->fresh()->current_stock);
        $this->assertSame(560.0, (float) $this->supplier->fresh()->current_balance);
    }
}
