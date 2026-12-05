<?php

namespace Tests\Feature\Numbering;

use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\Store;
use App\Services\CounterSequenceService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route;
use ReflectionClass;
use ReflectionMethod;
use Tests\TestCase;

/**
 * T5.2 (ONL-001, DOC-002, plan §8 step 5) — `counter_sequences` is frozen.
 *
 * The store server numbers every document now, so the table that let one
 * workstation run ahead of the rest keeps its history for the migration survey
 * (T7.1–T7.3) and takes no further movement. Three things prove the freeze: no
 * door leases a block or reshapes a series, the reads the till boots from write
 * nothing, and no request-handling code can save a cursor. The table itself
 * stays until the migration report is clean on every store, which is why the
 * reads below have to keep answering.
 */
class NoCounterSeriesScanTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Frozen Series Store',
            'code' => 'FRZ-01',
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

    /** @return string the device token of a till that claimed this counter */
    private function tokenFor(Counter $counter): string
    {
        $issued = ActivationKey::generateForCounter($counter);

        return $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'],
            'device_uuid' => 'dev-' . uniqid(),
        ])->assertOk()->json('device_token');
    }

    /** @return list<string> every "METHOD /uri" the router answers */
    private function routeUris(): array
    {
        $uris = [];

        foreach (Route::getRoutes()->getRoutes() as $route) {
            foreach ($route->methods() as $method) {
                if ($method === 'HEAD') {
                    continue;
                }
                $uris[] = $method . ' /api/' . preg_replace('#^api/#', '', $route->uri());
            }
        }

        $uris = array_values(array_unique($uris));
        sort($uris);

        return $uris;
    }

    /** @return array<string, string> phase-1 source file => its contents */
    private function phaseOneSources(): array
    {
        $files = array_merge(
            glob(app_path('Http') . '/*.php') ?: [],
            glob(app_path('Http/Controllers/*/*.php') ?: []),
            glob(app_path('Services') . '/*.php') ?: [],
            glob(app_path('Services/*/*.php') ?: []),
        );

        $sources = [];

        foreach ($files as $file) {
            $sources[$file] = (string) file_get_contents($file);
        }

        return $sources;
    }

    public function test_no_door_leases_or_reshapes_a_counter_series(): void
    {
        $known = [
            'POST /api/counter/sequences/lease',
            'POST /api/counters/{id}/lease-sequence',
            'POST /api/admin/counters/{id}/lease-sequence',
        ];

        foreach ($this->routeUris() as $route) {
            $this->assertStringNotContainsString('lease', strtolower($route), $route);
            $this->assertNotContains($route, $known);
        }
    }

    public function test_a_till_on_a_valid_token_still_cannot_lease(): void
    {
        $counter = $this->counter();
        $token = $this->tokenFor($counter);

        $doors = [
            '/api/counter/sequences/lease' => ['doc_type' => 'invoice', 'block_size' => 50],
            '/api/counters/' . $counter->id . '/lease-sequence' => ['doc_type' => 'invoice', 'allocate_block' => true],
            '/api/counters/' . $counter->counter_code . '/lease-sequence' => ['doc_type' => 'invoice', 'next_number' => 5000],
        ];

        foreach ($doors as $uri => $body) {
            $res = $this->postJson($uri, $body, ['X-Device-Token' => $token]);

            // 404 for a path that no longer exists, 405 where the URI answers
            // another verb; a closed door is either, never an answer.
            $this->assertContains($res->getStatusCode(), [404, 405], $uri . ' answered ' . $res->getStatusCode());
        }

        $this->assertSame(0, DB::table('counter_sequences')->where('counter_id', $counter->id)->count());
    }

    public function test_the_manifest_reads_a_series_the_till_never_had(): void
    {
        $counter = $this->counter('C07');

        $manifest = app(CounterSequenceService::class)->manifest($counter);

        $this->assertCount(count(CounterSequenceService::DOC_TAILS), $manifest['items']);
        $this->assertSame('C07-INV', $manifest['items'][0]['prefix']);
        $this->assertSame(CounterSequenceService::DEFAULT_START, $manifest['items'][0]['next_number']);
        $this->assertSame(
            0,
            DB::table('counter_sequences')->where('counter_id', $counter->id)->count(),
            'the read side of a frozen table must not seed rows'
        );
    }

    public function test_reading_a_frozen_series_leaves_its_cursor_and_block_alone(): void
    {
        $counter = $this->counter();
        $fy = app(CounterSequenceService::class)->currentFinancialYear();

        DB::table('counter_sequences')->insert([
            'store_id' => $this->store->id,
            'counter_id' => $counter->id,
            'doc_type' => 'invoice',
            'financial_year' => $fy,
            'prefix' => 'C01-INV',
            'next_number' => 1050,
            'range_start' => 1001,
            'range_end' => 1099,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $frozen = DB::table('counter_sequences')->where('counter_id', $counter->id)->get()->all();

        $service = app(CounterSequenceService::class);
        $service->manifest($counter);
        $service->nextNumber($counter, 'invoice');
        $service->sequenceFor($counter, 'sales_return', $fy);

        $this->assertEquals($frozen, DB::table('counter_sequences')->where('counter_id', $counter->id)->get()->all());
    }

    public function test_a_till_booting_onto_a_counter_writes_no_series(): void
    {
        $counter = $this->counter();
        $token = $this->tokenFor($counter);

        $this->assertSame(0, DB::table('counter_sequences')->count());

        $this->getJson('/api/counter/sequences', ['X-Device-Token' => $token])
            ->assertOk()
            ->assertJsonPath('success', true)
            ->assertJsonPath('counter_code', 'C01');

        $this->getJson('/api/counter/context', ['X-Device-Token' => $token])->assertOk();

        $this->assertSame(0, DB::table('counter_sequences')->count());
    }

    public function test_the_adapter_no_longer_offers_a_way_to_take_a_number(): void
    {
        $file = (new ReflectionClass(CounterSequenceService::class))->getFileName();

        foreach (['lease', 'issue', 'resolve', 'resolveForDocument', 'numberLiveDocument', 'ensureFor'] as $method) {
            $this->assertFalse(
                method_exists(CounterSequenceService::class, $method),
                "CounterSequenceService::{$method}() still lets a caller move the frozen series"
            );
        }

        foreach ((new ReflectionClass(CounterSequenceService::class))->getMethods(ReflectionMethod::IS_PUBLIC) as $method) {
            $this->assertDoesNotMatchRegularExpression(
                '/^(lease|issue|consume|resolve|number|adopt|step|ensure|advance|save)/i',
                $method->getName(),
                "CounterSequenceService::{$method->getName()}() is still a write"
            );
        }

        $this->assertFalse(method_exists(\App\Http\Controllers\Api\CounterSequenceController::class, 'lease'));
        $this->assertFalse(method_exists(\App\Http\Controllers\Api\CounterController::class, 'leaseSequence'));

        $this->assertStringNotContainsString(
            'DEFAULT_BLOCK_SIZE',
            (string) file_get_contents($file),
            'a block size only means something to a lease'
        );
    }

    public function test_a_straggler_bill_is_filed_under_the_store_series_not_the_frozen_one(): void
    {
        $counter = $this->counter();
        $token = $this->tokenFor($counter);
        $fy = app(CounterSequenceService::class)->currentFinancialYear();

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

        $number = DB::table('invoices')->where('external_id', 'straggler_inv_1')->value('invoice_number');
        $this->assertNotNull($number);

        // DOC-001: one continuous series per store, whatever spelling the till
        // carried in its queue.
        $this->assertSame("INV/{$fy}/0001", $number);
        $this->assertSame(
            0,
            DB::table('counter_sequences')->count(),
            'the legacy intake may not move the frozen counter series'
        );
    }

    public function test_no_request_handling_code_writes_the_frozen_table(): void
    {
        $patterns = [
            'seeding a series row' => '/CounterSequence::(firstOrCreate|updateOrCreate|create|insert)\s*\(/',
            'writing the table directly' => "/counter_sequences['\"]\s*\)\s*->\s*(insert|upsert|update|delete|increment|decrement)/",
            'saving a series model' => '/\$sequence->(save|update|forceFill|delete)\s*\(/',
            'moving a cursor by hand' => "/(next_number|range_end)['\"]\s*=>\s*[^,\n]*\+\s*1/",
        ];

        foreach ($this->phaseOneSources() as $file => $source) {
            if (!preg_match('/CounterSequence|counter_sequences/', $source)) {
                continue;
            }

            foreach ($patterns as $reason => $pattern) {
                $this->assertDoesNotMatchRegularExpression(
                    $pattern,
                    $source,
                    basename($file) . " still moves a counter series ({$reason})"
                );
            }
        }
    }

    private function looksLikeAWrite(string $name): bool
    {
        return preg_match('/^(lease|issue|consume|resolve|number|adopt|stepPast|ensure|advance)/i', $name) === 1;
    }
}
