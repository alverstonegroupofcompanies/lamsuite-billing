<?php

namespace Tests\Feature;

use App\Models\Invoice;
use App\Models\MigrationIdMap;
use App\Models\MigrationRun;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Purchase;
use App\Models\Store;
use App\Services\Migration\MigrationPipelineRunner;
use App\Services\Migration\MigrationRollbackService;
use App\Services\Migration\MigrationScopeResolver;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use RuntimeException;
use Tests\TestCase;

/**
 * Single-record migration: one legacy document plus whatever it needs, no stock movement.
 */
class MigrationSingleRecordTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Single Record Pharmacy',
            'code' => 'STR-SRM',
            'gstin' => '32ABCDE1234F1Z5',
            'state_code' => '32',
            'tax_mode' => 'exclusive',
        ]);
    }

    private function source(): array
    {
        return [
            'groups' => [['id' => 'g1', 'name' => 'Tablets']],
            'customers' => [
                ['id' => 'c1', 'name' => 'Asha Nair', 'phone' => '9847000001', 'current_balance' => 500],
                ['id' => 'c2', 'name' => 'Other Customer', 'phone' => '9847000002'],
            ],
            'suppliers' => [['id' => 's1', 'name' => 'Medico Distributors', 'gstin' => '32AAAAA0000A1Z5']],
            'products' => [
                ['id' => 'p1', 'name' => 'Paracetamol 500', 'barcode' => 'BC-P1', 'mrp' => 30, 'sel_rate' => 25,
                    'gst_percent' => 12, 'current_stock' => 80, 'category_id' => 'g1',
                    'batches' => [['id' => 'b1', 'batch_no' => 'B-001', 'stock_qty' => 80, 'expiry_date' => '2028-01-31']]],
                ['id' => 'p2', 'name' => 'Cetirizine 10', 'barcode' => 'BC-P2', 'mrp' => 20, 'sel_rate' => 15,
                    'gst_percent' => 12, 'current_stock' => 40],
                ['id' => 'p3', 'name' => 'Untouched Product', 'barcode' => 'BC-P3', 'mrp' => 10, 'current_stock' => 5],
            ],
            'invoices' => [
                ['id' => 101, 'invoice_number' => 'INV-101', 'invoice_date' => '2026-03-01', 'customer_id' => 'c1',
                    'subtotal' => 100, 'tax_total' => 12, 'grand_total' => 112, 'paid_amount' => 112,
                    'items' => [
                        ['product_id' => 'p1', 'product_name' => 'Paracetamol 500', 'barcode' => 'BC-P1', 'batch_no' => 'B-001',
                            'expiry_date' => '2028-01-31', 'qty' => 2, 'unit_price' => 25, 'mrp' => 30, 'taxable_amount' => 50, 'tax_amount' => 6, 'gst_percent' => 12, 'total_amount' => 56],
                        ['product_id' => 'p2', 'product_name' => 'Cetirizine 10', 'barcode' => 'BC-P2', 'qty' => 3, 'unit_price' => 15, 'mrp' => 20, 'taxable_amount' => 45, 'tax_amount' => 5.4, 'gst_percent' => 12, 'total_amount' => 50.4],
                    ]],
                ['id' => 102, 'invoice_number' => 'INV-102', 'invoice_date' => '2026-03-02', 'customer_id' => 'c2',
                    'subtotal' => 10, 'tax_total' => 0, 'grand_total' => 10,
                    'items' => [['product_id' => 'p3', 'product_name' => 'Untouched Product', 'qty' => 1, 'unit_price' => 10, 'taxable_amount' => 10, 'total_amount' => 10]]],
            ],
            'credit_notes' => [
                ['id' => 201, 'credit_note_number' => 'CN-1', 'invoice_date' => '2026-03-05', 'customer_id' => 'c1',
                    'original_invoice_id' => 101, 'subtotal' => 25, 'tax_total' => 3, 'grand_total' => 28,
                    'items' => [['product_id' => 'p1', 'product_name' => 'Paracetamol 500', 'barcode' => 'BC-P1', 'qty' => 1, 'unit_price' => 25, 'taxable_amount' => 25, 'tax_amount' => 3, 'gst_percent' => 12, 'total_amount' => 28]]],
            ],
            'purchases' => [
                ['id' => 301, 'invoice_number' => 'PUR-301', 'invoice_date' => '2026-02-20', 'supplier_id' => 's1',
                    'subtotal' => 200, 'tax_total' => 24, 'grand_total' => 224,
                    'items' => [['product_id' => 'p9', 'product_name' => 'Ghost Syrup', 'barcode' => 'BC-GHOST', 'batch_no' => 'G-7', 'expiry_date' => '2027-06-30',
                        'qty' => 10, 'unit_price' => 20, 'mrp' => 35, 'taxable_amount' => 200, 'tax_amount' => 24, 'gst_percent' => 12, 'total_amount' => 224]]],
            ],
        ];
    }

    private function resolve(array $source, string $type, string $ref): array
    {
        return (new MigrationScopeResolver())->resolve($this->store->id, $source, $type, $ref);
    }

    private function migrate(array $narrowed, bool $dry = false): MigrationRun
    {
        $run = MigrationRun::create([
            'store_id' => $this->store->id,
            'run_uuid' => (string) Str::uuid(),
            'source_type' => 'file',
            'status' => 'running',
            'mapping_config' => ['tax_mode' => 'exclusive'],
        ]);
        (new MigrationPipelineRunner())->execute($run, $narrowed, $dry);

        return $run;
    }

    private function kinds(array $plan, string $status): array
    {
        return array_values(array_map(fn ($p) => $p['kind'], array_filter($plan, fn ($p) => $p['status'] === $status)));
    }

    public function test_invoice_brings_its_party_products_and_masters_and_nothing_else(): void
    {
        $r = $this->resolve($this->source(), 'invoice', 'INV-101');
        $this->migrate($r['source']);

        $this->assertSame(1, Invoice::where('store_id', $this->store->id)->count());
        $this->assertSame('INV-101', Invoice::first()->invoice_number);
        $this->assertSame(['Paracetamol 500', 'Cetirizine 10'], Product::orderBy('id')->pluck('name')->all());
        $this->assertSame(['Asha Nair'], Party::pluck('name')->all());
        $this->assertNotNull(Product::where('name', 'Paracetamol 500')->value('category_id'), 'the group came along');
        $this->assertSame(2, Invoice::first()->items()->whereNotNull('product_id')->count(), 'both lines are linked');
    }

    public function test_no_stock_moves_for_created_products_and_batches(): void
    {
        $r = $this->resolve($this->source(), 'invoice', 'INV-101');
        $this->migrate($r['source']);

        $this->assertEquals(0, Product::sum('current_stock'));
        $batch = ProductBatch::where('batch_no', 'B-001')->first();
        $this->assertNotNull($batch, 'the line batch exists so the bill keeps its batch and expiry');
        $this->assertEquals(0, $batch->stock_qty);
        $this->assertSame(1, ProductBatch::count(), 'the source batch with 80 on hand was not imported');
    }

    public function test_existing_product_is_linked_not_rewritten_or_duplicated(): void
    {
        $existing = Product::create([
            'store_id' => $this->store->id, 'name' => 'Paracetamol 500', 'barcode' => 'BC-P1',
            'mrp' => 99, 'sel_rate' => 99, 'current_stock' => 7,
        ]);

        $r = $this->resolve($this->source(), 'invoice', 'INV-101');
        $this->assertContains('product', $this->kinds($r['plan'], 'exists'));
        $this->migrate($r['source']);

        $this->assertSame(1, Product::where('barcode', 'BC-P1')->count());
        $existing->refresh();
        $this->assertEquals(99, $existing->mrp, 'the store\'s own price is kept');
        $this->assertEquals(7, $existing->current_stock, 'the store\'s own stock is kept');
        $this->assertSame($existing->id, Invoice::first()->items()->orderBy('id')->first()->product_id);
    }

    public function test_existing_party_matched_by_phone_is_reused(): void
    {
        $party = Party::create(['store_id' => $this->store->id, 'type' => 'customer', 'name' => 'A. Nair', 'phone' => '+91 98470 00001']);

        $r = $this->resolve($this->source(), 'invoice', 'INV-101');
        $this->migrate($r['source']);

        $this->assertSame(1, Party::where('type', 'customer')->count());
        $this->assertSame($party->id, (int) Invoice::first()->customer_id);
    }

    public function test_credit_note_pulls_its_original_bill_when_missing(): void
    {
        $r = $this->resolve($this->source(), 'credit_note', 'CN-1');
        $this->assertContains('original_invoice', $this->kinds($r['plan'], 'create'));
        $this->migrate($r['source']);

        $this->assertSame(2, Invoice::count());
        $note = Invoice::where('invoice_number', '!=', 'INV-101')->first();
        $this->assertSame((int) Invoice::where('invoice_number', 'INV-101')->value('id'), (int) $note->original_invoice_id);
    }

    public function test_credit_note_links_to_original_already_imported(): void
    {
        $this->migrate($this->resolve($this->source(), 'invoice', 'INV-101')['source']);

        $r = $this->resolve($this->source(), 'credit_note', 'CN-1');
        $this->assertContains('original_invoice', $this->kinds($r['plan'], 'exists'));
        $this->migrate($r['source']);

        $this->assertSame(2, Invoice::count());
        $this->assertSame(2, Product::count(), 'no products were re-created');
        $this->assertSame(1, Party::where('type', 'customer')->count());
    }

    public function test_purchase_with_a_product_missing_from_the_catalog_builds_it_from_the_line(): void
    {
        $r = $this->resolve($this->source(), 'purchase', 'PUR-301');
        $this->assertNotEmpty($r['warnings']);
        $this->migrate($r['source']);

        $this->assertSame(1, Purchase::count());
        $ghost = Product::where('name', 'Ghost Syrup')->first();
        $this->assertNotNull($ghost);
        $this->assertSame('BC-GHOST', $ghost->barcode);
        $this->assertEquals(0, $ghost->current_stock);
        $this->assertSame(['Medico Distributors'], Party::where('type', 'supplier')->pluck('name')->all());
        $batch = ProductBatch::where('batch_no', 'G-7')->first();
        $this->assertNotNull($batch);
        $this->assertEquals(0, $batch->stock_qty);
    }

    public function test_second_import_of_the_same_record_is_refused(): void
    {
        $this->migrate($this->resolve($this->source(), 'invoice', 'INV-101')['source']);

        $again = $this->resolve($this->source(), 'invoice', 'INV-101');
        $this->assertTrue($again['already_imported']);
        $this->assertSame([], $again['source']);
        $this->assertSame(1, Invoice::count());
    }

    public function test_dry_run_writes_nothing(): void
    {
        $r = $this->resolve($this->source(), 'invoice', 'INV-101');
        $this->migrate($r['source'], true);

        $this->assertSame(0, Invoice::count());
        $this->assertSame(0, Product::count());
        $this->assertSame(0, Party::count());
    }

    public function test_rollback_removes_the_record_and_what_it_created_only(): void
    {
        $keep = Product::create(['store_id' => $this->store->id, 'name' => 'Cetirizine 10', 'barcode' => 'BC-P2', 'mrp' => 20, 'sel_rate' => 15]);

        $run = $this->migrate($this->resolve($this->source(), 'invoice', 'INV-101')['source']);
        $this->assertSame(1, Invoice::count());

        (new MigrationRollbackService())->rollback($run);

        $this->assertSame(0, Invoice::count());
        $this->assertSame(0, Party::count());
        $this->assertSame(0, ProductBatch::count());
        $this->assertSame([$keep->id], Product::pluck('id')->map(fn ($i) => (int) $i)->all(), 'only the pre-existing product is left');
    }

    public function test_reference_by_source_id_and_unknown_or_ambiguous_references(): void
    {
        $r = $this->resolve($this->source(), 'invoice', '101');
        $this->assertSame('create', $r['plan'][0]['status']);

        $this->expectException(RuntimeException::class);
        $this->resolve($this->source(), 'invoice', 'NOPE-1');
    }

    public function test_reused_bill_number_asks_for_the_source_id(): void
    {
        $src = $this->source();
        $src['invoices'][] = ['id' => 103, 'invoice_number' => 'INV-101', 'invoice_date' => '2026-04-01', 'subtotal' => 5, 'grand_total' => 5, 'items' => []];

        try {
            $this->resolve($src, 'invoice', 'INV-101');
            $this->fail('A number shared by two bills must not be guessed.');
        } catch (RuntimeException $e) {
            $this->assertStringContainsString('source id', $e->getMessage());
        }

        $this->assertSame('create', $this->resolve($src, 'invoice', '103')['plan'][0]['status']);
    }

    public function test_previously_mapped_product_is_not_reimported(): void
    {
        $product = Product::create(['store_id' => $this->store->id, 'name' => 'Renamed Locally', 'barcode' => 'X', 'mrp' => 1, 'sel_rate' => 1]);
        MigrationIdMap::create(['store_id' => $this->store->id, 'migration_run_uuid' => 'earlier', 'entity_type' => 'product', 'old_id' => 'p1', 'new_id' => (string) $product->id]);

        $r = $this->resolve($this->source(), 'invoice', 'INV-101');
        $this->migrate($r['source']);

        $this->assertSame('Renamed Locally', $product->fresh()->name);
        $this->assertSame($product->id, Invoice::first()->items()->orderBy('id')->first()->product_id);
    }
}
