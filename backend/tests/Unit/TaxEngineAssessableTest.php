<?php

namespace Tests\Unit;

use App\Services\Tax\TaxEngine;
use PHPUnit\Framework\TestCase;

/**
 * EXP-02 "spread & recompute": an assessable charge joins each item's taxable value
 * and is taxed at the item's own rate. The PHP engine must answer identically to the
 * TypeScript one; the cases mirror taxEngine.assessable.test.ts.
 */
class TaxEngineAssessableTest extends TestCase
{
    private function line(string $id, array $over = []): array
    {
        return array_merge([
            'line_id' => $id,
            'product_id' => "p-{$id}",
            'product_name' => "Item {$id}",
            'qty' => 1,
            'unit_price' => 1000,
            'gst_percent' => 18,
            'hsn_code' => '30049099',
        ], $over);
    }

    private function doc(array $over = []): array
    {
        return array_merge([
            'store_state' => '32',
            'place_of_supply' => '32',
            'default_tax_mode' => 'exclusive',
            'lines' => [],
        ], $over);
    }

    public function test_spreads_into_line_taxable_and_taxes_at_item_rate(): void
    {
        $result = TaxEngine::calculateDocumentTaxes($this->doc([
            'lines' => [
                $this->line('L1', ['gst_percent' => 18]),
                $this->line('L2', ['gst_percent' => 12]),
            ],
            'charges' => [[
                'charge_id' => 'C1',
                'head_name' => 'Freight',
                'sac_code' => '996731',
                'amount' => 100,
                'gst_percent' => 18,
                'treatment' => 'add_to_cost',
                'spread_method' => 'value',
                'include_in_assessable' => true,
            ]],
        ]));

        $this->assertEquals(2100.0, $result['taxable_subtotal']);
        $this->assertEquals(1050.0, $result['lines'][0]['taxable_amount']);
        $this->assertEquals(189.0, $result['lines'][0]['total_tax']);
        $this->assertEquals(1050.0, $result['lines'][1]['taxable_amount']);
        $this->assertEquals(126.0, $result['lines'][1]['total_tax']);
        $this->assertEquals(0.0, $result['charge_taxable_total']);
        $this->assertEquals(0.0, $result['charge_total']);
        $this->assertEquals(0.0, $result['landed_cost_addition']);
        $this->assertEquals(2415.0, $result['grand_total']);
        $this->assertEqualsWithDelta(0.0, $result['reconciliation_identity_delta'], 0.005);

        $hsnCodes = array_column($result['hsn_summary'], 'hsn_code');
        $this->assertNotContains('996731', $hsnCodes, 'an assessable charge must not become its own SAC row');

        $charge = $result['charges'][0];
        $this->assertTrue($charge['include_in_assessable']);
        $this->assertEquals('add_to_cost', $charge['treatment']);
        $this->assertEquals(0.0, $charge['gst_rate']);
        $this->assertEquals(100.0, $charge['total_amount']);
        $this->assertSame([50.0, 50.0], array_column($charge['allocations'], 'allocated_amount'));
    }

    public function test_resplits_an_inclusive_line_at_the_item_rate(): void
    {
        $result = TaxEngine::calculateDocumentTaxes($this->doc([
            'lines' => [$this->line('L1', ['unit_price' => 1180, 'is_tax_inclusive' => true])],
            'charges' => [[
                'charge_id' => 'C1',
                'head_name' => 'Freight',
                'amount' => 236,
                'gst_percent' => 18,
                'spread_method' => 'value',
                'include_in_assessable' => true,
            ]],
        ]));

        $this->assertEquals(1200.0, $result['lines'][0]['taxable_amount']);
        $this->assertEquals(1416.0, $result['lines'][0]['total_amount']);
        $this->assertEquals(108.0, $result['lines'][0]['cgst_amount']);
        $this->assertEquals(108.0, $result['lines'][0]['sgst_amount']);
        $this->assertEquals(1416.0, $result['grand_total']);
        $this->assertEquals(0.0, $result['charge_total']);
        $this->assertEqualsWithDelta(0.0, $result['reconciliation_identity_delta'], 0.005);
    }

    public function test_splits_by_quantity_when_the_head_says_so(): void
    {
        $result = TaxEngine::calculateDocumentTaxes($this->doc([
            'lines' => [
                $this->line('L1', ['qty' => 1, 'unit_price' => 500, 'gst_percent' => 5]),
                $this->line('L2', ['qty' => 3, 'unit_price' => 500, 'gst_percent' => 5]),
            ],
            'charges' => [[
                'charge_id' => 'C1',
                'head_name' => 'Loading',
                'amount' => 40,
                'gst_percent' => 0,
                'spread_method' => 'quantity',
                'include_in_assessable' => true,
            ]],
        ]));

        $this->assertSame([10.0, 30.0], array_column($result['charges'][0]['allocations'], 'allocated_amount'));
        $this->assertEquals(510.0, $result['lines'][0]['taxable_amount']);
        $this->assertEquals(1530.0, $result['lines'][1]['taxable_amount']);
    }

    public function test_a_legacy_charge_keeps_its_own_taxed_line_beside_an_assessable_one(): void
    {
        $result = TaxEngine::calculateDocumentTaxes($this->doc([
            'lines' => [$this->line('L1')],
            'charges' => [
                [
                    'charge_id' => 'C1',
                    'head_name' => 'Freight',
                    'amount' => 100,
                    'gst_percent' => 18,
                    'spread_method' => 'value',
                    'include_in_assessable' => true,
                ],
                [
                    'charge_id' => 'C2',
                    'head_name' => 'Other',
                    'amount' => 50,
                    'gst_percent' => 18,
                    'treatment' => 'add_to_cost',
                    'spread_method' => 'value',
                ],
            ],
        ]));

        $this->assertEquals(1100.0, $result['lines'][0]['taxable_amount']);
        $this->assertEquals(198.0, $result['lines'][0]['total_tax']);
        $this->assertEquals(50.0, $result['charge_taxable_total']);
        $this->assertEquals(59.0, $result['charge_total']);
        $this->assertEquals(50.0, $result['landed_cost_addition']);
        $this->assertEquals(1357.0, $result['grand_total']);
        $this->assertEqualsWithDelta(0.0, $result['reconciliation_identity_delta'], 0.005);
    }

    public function test_falls_back_to_its_own_rate_when_there_are_no_lines(): void
    {
        $result = TaxEngine::calculateDocumentTaxes($this->doc([
            'lines' => [],
            'charges' => [[
                'charge_id' => 'C1',
                'head_name' => 'Freight',
                'amount' => 100,
                'gst_percent' => 18,
                'spread_method' => 'value',
                'include_in_assessable' => true,
            ]],
        ]));

        $this->assertEquals(0.0, $result['taxable_subtotal']);
        $this->assertEquals(100.0, $result['charge_taxable_total']);
        $this->assertEquals(118.0, $result['charge_total']);
        $this->assertEquals(118.0, $result['grand_total']);
    }
}