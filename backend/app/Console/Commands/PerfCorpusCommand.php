<?php

namespace App\Console\Commands;

use App\Models\Store;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * T0.2 / ONL-006: the benchmark corpus the search budget is measured against.
 * Only ever run against a scratch database; production refuses without --force.
 */
class PerfCorpusCommand extends Command
{
    protected $signature = 'perf:corpus
        {--store= : Store id to seed (defaults to the first store)}
        {--products=100000}
        {--parties=20000}
        {--salespeople=2000}
        {--force : Allow running in production}';

    protected $description = 'Seed a benchmark corpus for search and numbering measurements';

    public function handle(): int
    {
        if (app()->environment('production') && !$this->option('force')) {
            $this->error('Refusing to seed a production database without --force.');

            return self::FAILURE;
        }

        $store = $this->option('store')
            ? Store::find((int) $this->option('store'))
            : Store::query()->orderBy('id')->first();

        if (!$store) {
            $this->error('No store found; create one first or pass --store.');

            return self::FAILURE;
        }

        $this->seedProducts((int) $store->id, (int) $this->option('products'));
        $this->seedParties((int) $store->id, (int) $this->option('parties'));
        $this->seedSalespeople((int) $store->id, (int) $this->option('salespeople'));

        $this->info("Corpus ready for store {$store->id}: products=" . DB::table('products')->where('store_id', $store->id)->count()
            . ', parties=' . DB::table('parties')->where('store_id', $store->id)->count()
            . ', salespeople=' . DB::table('salespeople')->where('store_id', $store->id)->count() . '.');

        return self::SUCCESS;
    }

    private function seedProducts(int $storeId, int $count): void
    {
        $existing = DB::table('products')->where('store_id', $storeId)->where('external_id', 'like', 'corpus-p-%')->count();
        $now = now();

        for ($i = $existing + 1; $i <= $count; $i += 500) {
            $rows = [];
            for ($n = $i; $n < min($i + 500, $count + 1); $n++) {
                $rows[] = [
                    'store_id' => $storeId,
                    'barcode' => '89' . str_pad((string) $n, 11, '0', STR_PAD_LEFT),
                    'name' => 'Corpus Product ' . str_pad((string) $n, 6, '0', STR_PAD_LEFT),
                    'print_name' => 'CORPUS ' . $n,
                    'generic_name' => 'Corpus Generic ' . ($n % 500),
                    'hsn_sac_code' => '3004',
                    'mrp' => 100 + ($n % 900),
                    'sel_rate' => 90 + ($n % 800),
                    'gst_percent' => $n % 3 === 0 ? 12 : 5,
                    'units_per_pack' => 1,
                    'current_stock' => 100,
                    'is_active' => true,
                    'external_id' => 'corpus-p-' . $n,
                    'version' => 1,
                    'created_at' => $now,
                    'updated_at' => $now,
                ];
            }
            DB::table('products')->insert($rows);
        }
    }

    private function seedParties(int $storeId, int $count): void
    {
        $existing = DB::table('parties')->where('store_id', $storeId)->where('type', 'customer')->where('name', 'like', 'Corpus Customer %')->count();
        $now = now();

        for ($i = $existing + 1; $i <= $count; $i += 500) {
            $rows = [];
            for ($n = $i; $n < min($i + 500, $count + 1); $n++) {
                $rows[] = [
                    'store_id' => $storeId,
                    'type' => 'customer',
                    'name' => 'Corpus Customer ' . str_pad((string) $n, 6, '0', STR_PAD_LEFT),
                    'phone' => '9' . str_pad((string) $n, 9, '0', STR_PAD_LEFT),
                    'state_code' => '32',
                    'is_active' => true,
                    'created_at' => $now,
                    'updated_at' => $now,
                ];
            }
            DB::table('parties')->insert($rows);
        }
    }

    private function seedSalespeople(int $storeId, int $count): void
    {
        $existing = DB::table('salespeople')->where('store_id', $storeId)->where('code', 'like', 'CORPUS-%')->count();
        $now = now();

        for ($i = $existing + 1; $i <= $count; $i += 500) {
            $rows = [];
            for ($n = $i; $n < min($i + 500, $count + 1); $n++) {
                $rows[] = [
                    'store_id' => $storeId,
                    'name' => 'Corpus Salesperson ' . str_pad((string) $n, 5, '0', STR_PAD_LEFT),
                    'code' => 'CORPUS-' . str_pad((string) $n, 5, '0', STR_PAD_LEFT),
                    'is_active' => true,
                    'version' => 1,
                    'created_at' => $now,
                    'updated_at' => $now,
                ];
            }
            DB::table('salespeople')->insert($rows);
        }
    }
}
