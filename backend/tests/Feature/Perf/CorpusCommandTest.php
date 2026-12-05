<?php

namespace Tests\Feature\Perf;

use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/** T0.2: the benchmark corpus exists and is safely rerunnable. */
class CorpusCommandTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        if (env('PERF') !== '1') {
            $this->markTestSkipped('Set PERF=1 to run the benchmark corpus test.');
        }
    }

    public function test_the_corpus_seeds_and_reruns_without_duplicates(): void
    {
        $store = Store::create([
            'name' => 'Perf Store',
            'code' => 'PERF-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
        ]);

        $this->artisan('perf:corpus', [
            '--store' => $store->id,
            '--products' => 20,
            '--parties' => 10,
            '--salespeople' => 5,
        ])->assertExitCode(0);

        $this->assertSame(20, \DB::table('products')->where('store_id', $store->id)->count());
        $this->assertSame(10, \DB::table('parties')->where('store_id', $store->id)->count());
        $this->assertSame(5, \DB::table('salespeople')->where('store_id', $store->id)->count());

        $this->artisan('perf:corpus', [
            '--store' => $store->id,
            '--products' => 20,
            '--parties' => 10,
            '--salespeople' => 5,
        ])->assertExitCode(0);

        $this->assertSame(20, \DB::table('products')->where('store_id', $store->id)->count());
    }
}
