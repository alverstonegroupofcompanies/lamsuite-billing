<?php

namespace Tests\Feature;

use App\Models\MigrationRun;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\StockLedgerEntry;
use App\Models\Store;
use App\Services\Migration\MigrationPipelineRunner;
use App\Services\Migration\MigrationRollbackService;
use App\Services\Migration\StockSheetReader;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;
use ZipArchive;

class MigrationStockSheetTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Sheet Pharmacy', 'code' => 'STR-SHT', 'state_code' => '32', 'tax_mode' => 'inclusive',
        ]);
    }

    public function test_strips_and_loose_become_tablets(): void
    {
        ['bundle' => $bundle, 'issues' => $issues] = $this->sheet();

        $this->assertCount(2, $bundle['products']);
        $this->assertSame(41.0, $bundle['product_batches'][0]['stock_qty']);
        $this->assertSame(15, $bundle['products'][0]['units_per_pack']);
        $this->assertSame('2027-10-01', $bundle['product_batches'][0]['expiry_date']);
        $this->assertSame([], $issues);
    }

    public function test_a_number_at_the_end_of_a_name_is_not_read_as_a_pack_size(): void
    {
        $bundle = $this->sheet([
            ['Vita SR 200', '3004', '5', '', '2', '0', 'V1', '01-Jan-28', '50', '40'],
            ['Vita SR 200', '3004', '5', '', '1', '3', 'V2', '01-Jan-28', '50', '40'],
        ])['bundle'];

        $this->assertSame(1, $bundle['products'][0]['units_per_pack']);
        $this->assertSame([2.0, 1.0], array_column($bundle['product_batches'], 'stock_qty'));
    }

    public function test_import_books_opening_stock_and_can_be_repeated_and_rolled_back(): void
    {
        $bundle = $this->sheet()['bundle'];
        // Already typed into the store by name, as a names-only import leaves it.
        $typed = Product::create(['store_id' => $this->store->id, 'name' => 'Cetzine 10', 'barcode' => 'MED00001', 'mrp' => 0, 'sel_rate' => 0]);

        $first = $this->import($bundle);
        $this->assertSame(2, Product::where('store_id', $this->store->id)->count());
        $this->assertSame(2, ProductBatch::count());
        $this->assertEqualsWithDelta(81.0, (float) StockLedgerEntry::where('event_type', 'OPENING_STOCK')->sum('qty_delta'), 0.001);
        $this->assertEqualsWithDelta(40.0, (float) $typed->fresh()->current_stock, 0.001);

        app(MigrationRollbackService::class)->rollback($first);
        $this->assertSame([$typed->id], Product::where('store_id', $this->store->id)->pluck('id')->all());
        $this->assertSame(0, ProductBatch::count());
        $this->assertSame(0, StockLedgerEntry::count());
        $this->assertEqualsWithDelta(0.0, (float) $typed->fresh()->current_stock, 0.001);

        $this->import($bundle);
        $bundle['product_batches'][1]['stock_qty'] = 1.0;
        $this->import($bundle);
        $this->assertSame(2, ProductBatch::count());
        $this->assertEqualsWithDelta(42.0, (float) StockLedgerEntry::sum('qty_delta'), 0.001);
    }

    private function import(array $bundle): MigrationRun
    {
        $run = MigrationRun::create([
            'store_id' => $this->store->id, 'run_uuid' => (string) Str::uuid(), 'source_type' => 'file', 'status' => 'running',
        ]);
        app(MigrationPipelineRunner::class)->execute($run, $bundle);

        return $run;
    }

    private function sheet(?array $items = null): array
    {
        $header = ['Product Name', 'HSN', 'GST %', 'Pack Size', 'Strips', 'Loose', 'Batch', 'EXP', 'M.R.P.', 'Purchase Price'];
        $rows = [$header, ...($items ?? [
            ['Aciloc 15S 15', '3004', '5', '15', '2', '11', 'A1', '01-Oct-27', '40', '30'],
            ['Cetzine 10', '3004', '5', '10', '4', '0', 'C1', '01-Jan-28', '20', '12'],
        ])];
        $xml = '';
        foreach ($rows as $r => $row) {
            $xml .= '<row r="'.($r + 1).'">';
            foreach ($row as $c => $value) {
                $xml .= '<c r="'.chr(65 + $c).($r + 1).'" t="inlineStr"><is><t>'.$value.'</t></is></c>';
            }
            $xml .= '</row>';
        }
        $path = tempnam(sys_get_temp_dir(), 'sheet');
        $zip = new ZipArchive();
        $zip->open($path, ZipArchive::OVERWRITE);
        $zip->addFromString('xl/worksheets/sheet1.xml', '<worksheet><sheetData>'.$xml.'</sheetData></worksheet>');
        $zip->close();

        try {
            return (new StockSheetReader())->read($path);
        } finally {
            unlink($path);
        }
    }
}
