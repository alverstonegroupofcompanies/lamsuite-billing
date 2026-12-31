<?php

namespace Tests\Feature;

use App\Models\Store;
use App\Services\Quotations\QuotationWriter;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class QuotationEditKeepsTaxModeTest extends TestCase
{
    use RefreshDatabase;

    private function save(array $extra, array $item = [])
    {
        $store = Store::create(['name' => 'Q Store', 'code' => 'QS1', 'state_code' => '32']);
        $writer = app(QuotationWriter::class);

        $quotation = $writer->save($extra + [
            'invoice_date' => now()->toDateString(),
            'status' => 'draft',
            'items' => [$item + ['product_name' => 'Item', 'qty' => 2, 'unit_price' => 112, 'gst_percent' => 12]],
        ], $store->id, $store);

        return [$writer, $quotation->fresh()->load('items')];
    }

    public function test_an_inclusive_quotation_is_read_back_as_inclusive(): void
    {
        [$writer, $q] = $this->save(['tax_mode' => 'inclusive']);

        $this->assertSame('inclusive', $writer->storedTaxMode($q));
        $this->assertEqualsWithDelta(224, (float) $q->grand_total, 0.01);
    }

    public function test_an_exclusive_quotation_stays_exclusive(): void
    {
        [$writer, $q] = $this->save([]);

        $this->assertSame('exclusive', $writer->storedTaxMode($q));
    }

    public function test_a_bill_discount_comes_off_the_total_and_is_told_apart_from_line_discounts(): void
    {
        [$writer, $q] = $this->save(
            ['tax_mode' => 'inclusive', 'bill_discount_amount' => 20],
            ['discount_percent' => 10, 'discount_amount' => 0]
        );

        // 224, less 22.40 on the line, less 20 on the bill.
        $this->assertEqualsWithDelta(181.60, (float) $q->grand_total, 0.01);
        $this->assertEqualsWithDelta(20, $writer->storedBillDiscount($q), 0.01);
        $this->assertSame('inclusive', $writer->storedTaxMode($q));
    }

    public function test_no_quotation_door_refuses_a_long_state_label(): void
    {
        // "29-Karnataka" is longer than the old limit of ten; the longest state label is over forty.
        foreach (['QuotationController', 'AdminTransactionController', 'PurchaseController'] as $door) {
            $source = file_get_contents(app_path("Http/Controllers/Api/{$door}.php"));
            $this->assertStringContainsString("'place_of_supply' => 'nullable|string|max:60'", $source);
        }
    }
}
