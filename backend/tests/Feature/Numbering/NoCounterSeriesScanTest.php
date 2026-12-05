<?php

namespace Tests\Feature\Numbering;

use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\Store;
use App\Services\DocumentNumbering\FinancialYearResolver;
use App\Services\DocumentNumbering\NumberAllocator;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route;
use RecursiveDirectoryIterator;
use RecursiveIteratorIterator;
use Tests\TestCase;

/**
 * T1.2 / T1.9 (DOC-001, DOC-013, CR 2026-12-05) — the counter no longer owns a
 * number series.
 *
 * One sequence per store, document type and financial year numbers every
 * document; the counter is recorded on the document and never moves its number.
 * So nothing in phase 1 may read, show, lease or edit a per-counter series: the
 * till learns the store's series from its context (and `GET /api/numbering/series`)
 * for display only. The legacy `counter_sequences` table is kept only for the
 * migration survey until it is dropped at cutover, and nothing may write it.
 */
class NoCounterSeriesScanTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Store Series Store',
            'code' => 'SSS-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
        ]);
    }

    private function counter(string $code = 'C01'): Counter
    {
        return Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => $code,
            'counter_name' => "{$code} Counter",
            'location_name' => 'Shop floor',
        ]);
    }

    /** @return array{0:string,1:array} the device token and the whole claim reply */
    private function claim(Counter $counter): array
    {
        $issued = ActivationKey::generateForCounter($counter);

        $reply = $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'],
            'device_uuid' => 'dev-' . uniqid(),
        ])->assertOk()->json();

        return [$reply['device_token'], $reply];
    }

    private function fy(): string
    {
        return app(FinancialYearResolver::class)->resolve($this->store->id, now());
    }

    /** @return list<string> every "METHOD /uri" the router answers */
    private function routeUris(): array
    {
        $uris = [];

        foreach (Route::getRoutes()->getRoutes() as $route) {
            foreach ($route->methods() as $method) {
                if ($method !== 'HEAD') {
                    $uris[] = $method . ' /' . $route->uri();
                }
            }
        }

        return array_values(array_unique($uris));
    }

    private function invoiceSeries(array $items): array
    {
        $row = collect($items)->firstWhere('doc_type', 'sales_invoice');
        $this->assertNotNull($row, 'the store series lists the sales invoice');

        return $row;
    }

    public function test_the_counter_series_doors_are_gone(): void
    {
        $routes = $this->routeUris();

        $this->assertNotContains('GET /api/counter/sequences', $routes);
        $this->assertNotContains('PUT /api/admin/counters/{id}/sequence', $routes);
        $this->assertContains('GET /api/numbering/series', $routes);

        foreach ($routes as $route) {
            $this->assertStringNotContainsString('lease', strtolower($route), $route);
        }
    }

    public function test_no_application_code_names_the_counter_series_service(): void
    {
        $this->assertFalse(class_exists('App\\Services\\CounterSequenceService'));
        $this->assertFalse(class_exists('App\\Http\\Controllers\\Api\\CounterSequenceController'));

        $files = new RecursiveIteratorIterator(new RecursiveDirectoryIterator(app_path()));

        foreach ($files as $file) {
            if ($file->getExtension() !== 'php') {
                continue;
            }

            $this->assertStringNotContainsString(
                'CounterSequenceService',
                (string) file_get_contents($file->getPathname()),
                $file->getPathname() . ' still reaches for the counter series'
            );
        }
    }

    public function test_claim_context_and_series_door_answer_the_store_series(): void
    {
        [$token, $claim] = $this->claim($this->counter());
        $fy = $this->fy();

        $this->assertArrayNotHasKey('sequences', $claim);
        $fromClaim = $this->invoiceSeries($claim['numbering']['items']);
        $this->assertSame($this->docPrefix('INV', $fy), $fromClaim['prefix']);
        $this->assertSame($this->docNo('INV', $fy, 1), $fromClaim['next_number']);
        $this->assertSame($fy, $fromClaim['financial_year']);
        $this->assertFalse($fromClaim['locked']);

        $context = $this->getJson('/api/counter/context', ['X-Device-Token' => $token])->assertOk()->json();
        $this->assertArrayNotHasKey('sequences', $context);
        $this->assertSame($fromClaim, $this->invoiceSeries($context['numbering']['items']));

        $door = $this->getJson('/api/numbering/series', ['X-Device-Token' => $token])
            ->assertOk()
            ->assertJsonPath('success', true)
            ->json();
        $this->assertSame($fromClaim, $this->invoiceSeries($door['items']));

        $this->assertSame(0, DB::table('counter_sequences')->count(), 'no counter series is seeded');
        $this->assertSame(0, DB::table('document_sequences')->count(), 'reading the series writes nothing');
    }

    public function test_two_counters_of_one_store_see_one_series_that_follows_issued_numbers(): void
    {
        [$tokenA] = $this->claim($this->counter('C01'));
        [$tokenB] = $this->claim($this->counter('C02'));
        $fy = $this->fy();

        DB::transaction(fn () => app(NumberAllocator::class)
            ->reserve($this->store->id, 'sales_invoice', now()->toDateString()));

        foreach ([$tokenA, $tokenB] as $token) {
            $row = $this->invoiceSeries(
                $this->getJson('/api/numbering/series', ['X-Device-Token' => $token])->assertOk()->json('items')
            );

            $this->assertSame($this->docNo('INV', $fy, 2), $row['next_number']);
            $this->assertTrue($row['locked'], 'a series that issued a number is locked');
        }
    }

    public function test_the_series_door_needs_a_claimed_counter(): void
    {
        $this->getJson('/api/numbering/series')->assertStatus(401);
    }

    public function test_a_straggler_bill_is_filed_under_the_store_series(): void
    {
        $counter = $this->counter();
        [$token] = $this->claim($counter);
        $fy = $this->fy();

        $this->postJson('/api/sync/push/invoices', [
            'store_id' => $this->store->id,
            'invoices' => [[
                'external_id' => 'straggler_inv_1',
                'invoice_number' => 'TEMP-C01-4821',
                'is_offline_temp' => true,
                'counter_code' => $counter->counter_code,
                'customer_name' => 'Walk-in',
                'payment_mode' => 'Cash',
                'grand_total' => 112.00,
                'taxable_subtotal' => 100.00,
                'tax_total' => 12.00,
                'payments' => [['mode' => 'Cash', 'amount' => 112.00]],
            ]],
        ], ['X-Device-Token' => $token])->assertOk();

        $this->assertSame(
            $this->docNo('INV', $fy, 1),
            DB::table('invoices')->where('external_id', 'straggler_inv_1')->value('invoice_number')
        );
        $this->assertSame(0, DB::table('counter_sequences')->count());
    }

    public function test_no_application_code_writes_the_legacy_table(): void
    {
        $patterns = [
            'seeding a series row' => '/CounterSequence::(firstOrCreate|updateOrCreate|create|insert)\s*\(/',
            'writing the table directly' => "/counter_sequences['\"]\s*\)\s*->\s*(insert|upsert|update|delete|increment|decrement)/",
            'inserting through a helper' => "/insert\(\s*['\"]counter_sequences['\"]/",
            'saving a series model' => '/\$sequence->(save|update|forceFill|delete)\s*\(/',
        ];

        $files = new RecursiveIteratorIterator(new RecursiveDirectoryIterator(app_path()));

        foreach ($files as $file) {
            if ($file->getExtension() !== 'php') {
                continue;
            }

            $source = (string) file_get_contents($file->getPathname());

            foreach ($patterns as $reason => $pattern) {
                $this->assertDoesNotMatchRegularExpression(
                    $pattern,
                    $source,
                    basename($file->getPathname()) . " still writes a counter series ({$reason})"
                );
            }
        }
    }
}
