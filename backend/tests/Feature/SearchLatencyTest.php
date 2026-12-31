<?php

namespace Tests\Feature;

use App\Models\Counter;
use App\Models\Party;
use App\Models\Product;
use App\Models\Salesperson;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * ONL-006 / NFR-PERF-02 — search is a server door: store-scoped, prefix
 * indexed, timed, and fast enough on the reference corpus that no cache is
 * needed (the decision itself is recorded in ADR 0004).
 *
 * The corpus benchmark is opt-in: `PERF=1 phpunit --filter SearchLatencyTest`.
 * Everything else here runs in the normal suite.
 */
class SearchLatencyTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Search Store',
            'code' => 'SRCH-01',
            'state_code' => '32',
            'is_active' => true,
        ]);
    }

    private function search(string $path, array $query = [])
    {
        return $this->withHeaders(['X-Store-Id' => (string) $this->store->id])
            ->getJson('/api/search/' . $path . '?' . http_build_query($query));
    }

    public function test_products_answer_from_the_counters_own_store_only(): void
    {
        Product::create(['store_id' => $this->store->id, 'name' => 'Paracetamol 500', 'barcode' => '8901', 'mrp' => 20, 'sel_rate' => 18, 'gst_percent' => 12]);

        $other = Store::create(['name' => 'Other', 'code' => 'SRCH-02', 'is_active' => true]);
        Product::create(['store_id' => $other->id, 'name' => 'Paracetamol 650', 'barcode' => '8902', 'mrp' => 30, 'sel_rate' => 27, 'gst_percent' => 12]);

        $response = $this->search('products', ['query' => 'Para'])->assertOk();

        $this->assertCount(1, $response->json('products'));
        $this->assertSame('Paracetamol 500', $response->json('products.0.name'));
        $this->assertNotNull($response->json('took_ms'));
        $this->assertNotSame('', (string) $response->headers->get('X-Search-Time-Ms'));
    }

    public function test_a_barcode_prefix_resolves_a_product(): void
    {
        Product::create(['store_id' => $this->store->id, 'name' => 'Dolo 650', 'barcode' => '8901234567890', 'mrp' => 30, 'sel_rate' => 27, 'gst_percent' => 12]);

        $this->search('products', ['query' => '8901234567890'])
            ->assertOk()
            ->assertJsonPath('products.0.barcode', '8901234567890');
    }

    public function test_the_limit_defaults_to_20_and_is_capped_at_100(): void
    {
        foreach (range(1, 130) as $i) {
            Product::create([
                'store_id' => $this->store->id,
                'name' => sprintf('Item %03d', $i),
                'barcode' => 'B' . $i,
                'mrp' => 10, 'sel_rate' => 9, 'gst_percent' => 12,
            ]);
        }

        $this->search('products')->assertOk()->assertJsonCount(20, 'products');
        $this->search('products', ['limit' => 1000])->assertOk()->assertJsonCount(100, 'products');
    }

    /** ONL-006: a suggestion row says whether there is stock to sell, without loading batches. */
    public function test_a_product_row_counts_its_batches_in_stock(): void
    {
        $product = Product::create(['store_id' => $this->store->id, 'name' => 'Azithral 500', 'barcode' => 'AZ500', 'mrp' => 120, 'sel_rate' => 110, 'gst_percent' => 12]);
        foreach ([['A1', 5], ['A2', 0], ['A3', 2]] as [$batch, $qty]) {
            \App\Models\ProductBatch::create([
                'store_id' => $this->store->id, 'product_id' => $product->id, 'batch_no' => $batch,
                'expiry_date' => '2028-06-30', 'stock_qty' => $qty, 'mrp' => 120, 'selling_rate' => 110,
            ]);
        }

        $row = $this->search('products', ['query' => 'Azithral'])->assertOk()->json('products.0');

        $this->assertSame(2, (int) $row['batches_in_stock']);
        $this->assertArrayNotHasKey('batches', $row, 'batches load when a product is chosen, not per keystroke');
    }

    public function test_parties_match_by_name_and_phone_prefix(): void
    {
        Party::create(['store_id' => $this->store->id, 'type' => 'customer', 'name' => 'Anand Menon', 'phone' => '9847012345']);
        Party::create(['store_id' => $this->store->id, 'type' => 'customer', 'name' => 'Binu Thomas', 'phone' => '9895011111']);
        Party::create(['store_id' => $this->store->id, 'type' => 'supplier', 'name' => 'Anand Distributors']);

        $this->search('parties', ['query' => 'Anand'])
            ->assertOk()
            ->assertJsonCount(1, 'parties')
            ->assertJsonPath('parties.0.name', 'Anand Menon');

        $this->search('parties', ['query' => '9895'])
            ->assertOk()
            ->assertJsonPath('parties.0.name', 'Binu Thomas');
    }

    public function test_salespeople_answer_the_counters_men_only(): void
    {
        $counter = Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Counter 1',
        ]);

        Salesperson::create(['store_id' => $this->store->id, 'name' => 'Sree Kumar', 'code' => 'SK1']);
        Salesperson::create(['store_id' => $this->store->id, 'name' => 'Suresh Nair', 'code' => 'SN2', 'counter_ids' => [9999]]);

        $ids = collect($this->search('salespeople', ['query' => 'S'])->assertOk()->json('salespeople'))
            ->pluck('name')
            ->all();

        $this->assertContains('Sree Kumar', $ids);
        $this->assertNotContains('Suresh Nair', $ids, 'a person bound to another counter is not offered here');
    }

    public function test_the_search_indexes_exist(): void
    {
        $products = collect(\Illuminate\Support\Facades\Schema::getIndexes('products'))->pluck('name')->all();
        $parties = collect(\Illuminate\Support\Facades\Schema::getIndexes('parties'))->pluck('name')->all();
        $salespeople = collect(\Illuminate\Support\Facades\Schema::getIndexes('salespeople'))->pluck('name')->all();

        $this->assertContains('products_store_id_name_index', $products);
        $this->assertContains('products_store_id_barcode_index', $products);
        $this->assertContains('parties_store_type_name_index', $parties);
        $this->assertContains('parties_store_type_phone_index', $parties);
        $this->assertContains('salespeople_store_name_index', $salespeople);
        $this->assertContains('salespeople_store_code_index', $salespeople);
    }

    public function test_search_answers_within_the_budget_on_the_reference_corpus(): void
    {
        if (getenv('PERF') !== '1') {
            $this->markTestSkipped('Corpus benchmark — run with PERF=1.');
        }

        $this->buildCorpus(
            (int) (getenv('CORPUS_PRODUCTS') ?: 100000),
            (int) (getenv('CORPUS_PARTIES') ?: 20000),
            (int) (getenv('CORPUS_SALESPEOPLE') ?: 2000),
        );

        $productSamples = $this->sampleLatencies(fn (int $i) => $this->search('products', ['query' => 'Paracetamol ' . ($i % 10)]));
        $partySamples = $this->sampleLatencies(fn (int $i) => $this->search('parties', ['query' => 'Customer ' . ($i % 10)]));

        $productP95 = $this->p95($productSamples);
        $partyP95 = $this->p95($partySamples);

        fwrite(STDERR, sprintf(
            "\n[ONL-006] products p50=%.1fms p95=%.1fms · parties p50=%.1fms p95=%.1fms (corpus %d/%d/%d)\n",
            $this->percentile($productSamples, 50),
            $productP95,
            $this->percentile($partySamples, 50),
            $partyP95,
            (int) (getenv('CORPUS_PRODUCTS') ?: 100000),
            (int) (getenv('CORPUS_PARTIES') ?: 20000),
            (int) (getenv('CORPUS_SALESPEOPLE') ?: 2000),
        ));

        // PERF-001 (CR 2026-12-05): 150 ms end to end at the counter, of which
        // the server's share is 50 ms; the rest is the store's link.
        $this->assertLessThan(50.0, $productP95, 'product search p95 exceeds the PERF-001 server budget');
        $this->assertLessThan(50.0, $partyP95, 'party search p95 exceeds the PERF-001 server budget');
    }

    private function buildCorpus(int $products, int $parties, int $salespeople): void
    {
        $now = now();

        for ($offset = 0; $offset < $products; $offset += 1000) {
            $rows = [];
            for ($i = $offset; $i < min($offset + 1000, $products); $i++) {
                $rows[] = [
                    'store_id' => $this->store->id,
                    'barcode' => '890' . str_pad((string) $i, 10, '0', STR_PAD_LEFT),
                    'name' => 'Paracetamol ' . ($i % 10) . ' ' . str_pad((string) $i, 6, '0', STR_PAD_LEFT),
                    'mrp' => 20,
                    'sel_rate' => 18,
                    'gst_percent' => 12,
                    'units_per_pack' => 10,
                    'is_active' => true,
                    'created_at' => $now,
                    'updated_at' => $now,
                ];
            }
            DB::table('products')->insert($rows);
        }

        for ($offset = 0; $offset < $parties; $offset += 1000) {
            $rows = [];
            for ($i = $offset; $i < min($offset + 1000, $parties); $i++) {
                $rows[] = [
                    'store_id' => $this->store->id,
                    'type' => 'customer',
                    'name' => 'Customer ' . ($i % 10) . ' ' . str_pad((string) $i, 6, '0', STR_PAD_LEFT),
                    'phone' => '98470' . str_pad((string) $i, 5, '0', STR_PAD_LEFT),
                    'is_active' => true,
                    'created_at' => $now,
                    'updated_at' => $now,
                ];
            }
            DB::table('parties')->insert($rows);
        }

        for ($offset = 0; $offset < $salespeople; $offset += 500) {
            $rows = [];
            for ($i = $offset; $i < min($offset + 500, $salespeople); $i++) {
                $rows[] = [
                    'store_id' => $this->store->id,
                    'name' => 'Seller ' . str_pad((string) $i, 6, '0', STR_PAD_LEFT),
                    'code' => 'S' . str_pad((string) $i, 6, '0', STR_PAD_LEFT),
                    'is_active' => true,
                    'created_at' => $now,
                    'updated_at' => $now,
                ];
            }
            DB::table('salespeople')->insert($rows);
        }
    }

    /** @return list<float> */
    private function sampleLatencies(callable $call): array
    {
        $samples = [];
        for ($i = 0; $i < 60; $i++) {
            $start = hrtime(true);
            $call($i)->assertOk();
            $samples[] = (hrtime(true) - $start) / 1_000_000;
        }

        return $samples;
    }

    private function p95(array $samples): float
    {
        return $this->percentile($samples, 95);
    }

    private function percentile(array $samples, int $pct): float
    {
        sort($samples);
        $index = (int) ceil(($pct / 100) * count($samples)) - 1;

        return $samples[max(0, min($index, count($samples) - 1))];
    }
}
