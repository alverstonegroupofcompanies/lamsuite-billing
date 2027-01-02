<?php

namespace Tests\Feature\Reports;

use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\StockLedgerEntry;
use App\Models\User;

/** An admin corrects a batch's opening stock and the month's figures follow. */
class OpeningStockCorrectionTest extends ReportTestCase
{
    private Product $product;
    private ProductBatch $batch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2027-01-20 12:00:00');

        $this->product = Product::create(['store_id' => $this->store->id, 'name' => 'Dolo', 'barcode' => '890', 'gst_percent' => 12, 'is_active' => true]);
        $this->batch = ProductBatch::create(['store_id' => $this->store->id, 'product_id' => $this->product->id,
            'batch_no' => 'B1', 'expiry_date' => '2028-12-31', 'stock_qty' => 40]);

        // Sold 10 with nothing entered, then counted the shelf as 40.
        $this->movement('SALE', -10, '2027-01-05 10:00:00');
        $this->movement('ADJUSTMENT_IN', 50, '2027-01-10 10:00:00');
    }

    private function movement(string $event, float $qty, string $at): void
    {
        $entry = new StockLedgerEntry(['store_id' => $this->store->id, 'product_id' => $this->product->id,
            'batch_id' => $this->batch->id, 'event_type' => $event, 'qty_delta' => $qty]);
        $entry->created_at = $at;
        $entry->save();
    }

    private function user(string $role): User
    {
        return User::create(['name' => $role, 'email' => "$role@os.in", 'password' => bcrypt('password123'),
            'role' => $role, 'store_id' => $this->store->id]);
    }

    private function url(): string
    {
        return "/api/admin/batches/{$this->batch->id}/opening-stock";
    }

    private function statement(string $from, string $to): array
    {
        return $this->report('stock-statement', ['from' => $from, 'to' => $to])->assertOk()->json('rows.0');
    }

    public function test_correcting_opening_stock_gives_the_months_real_figures(): void
    {
        $this->actingAs($this->user('store_owner'), 'sanctum');

        $this->putJson($this->url(), ['opening_qty' => 50, 'opening_date' => '2027-01-01', 'current_qty' => 40])
            ->assertOk()->assertJson(['opening_qty' => 50, 'current_qty' => 40, 'opening_date' => '2027-01-01']);

        $row = $this->statement('2027-01-01', '2027-01-31');
        $this->assertEquals(50, $row['opening_qty']);
        $this->assertEquals(10, $row['sold_qty']);
        $this->assertEquals(0, $row['adjustment_qty']);
        $this->assertEquals(40, $row['closing_qty']);
        $this->assertEquals(40, (float) $this->batch->fresh()->stock_qty);
        $this->assertEquals(40, (float) $this->product->fresh()->current_stock);
        $this->assertEquals(40, $this->statement('2027-02-01', '2027-02-28')['opening_qty']);
    }

    public function test_a_second_correction_books_only_the_difference(): void
    {
        $this->actingAs($this->user('store_owner'), 'sanctum');
        $this->putJson($this->url(), ['opening_qty' => 50, 'opening_date' => '2027-01-01', 'current_qty' => 40])->assertOk();
        $this->putJson($this->url(), ['opening_qty' => 55, 'opening_date' => '2027-01-01', 'current_qty' => 45])->assertOk();

        $row = $this->statement('2027-01-01', '2027-01-31');
        $this->assertEquals(55, $row['opening_qty']);
        $this->assertEquals(45, $row['closing_qty']);
        $this->assertEquals(0, $row['adjustment_qty']);
    }

    public function test_only_the_owner_side_may_change_it(): void
    {
        $this->actingAs($this->user('manager'), 'sanctum');

        $this->putJson($this->url(), ['opening_qty' => 50, 'opening_date' => '2027-01-01', 'current_qty' => 40])->assertForbidden();
        $this->getJson($this->url())->assertForbidden();
        $this->assertSame(2, StockLedgerEntry::count());
    }
}
