<?php

namespace Tests\Feature\Numbering;

use App\Models\GstLockPeriod;
use App\Models\Invoice;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Services\Sync\IdempotencyLedger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * T2.8: when the answer to a bill is lost on the wire, the till asks the status
 * door before retrying. A saved bill is reported with its document; an attempt
 * still running says wait; an attempt that stopped without saving says retry —
 * and the retry under the same key files the bill exactly once.
 */
class WriteResolutionTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    private Product $product;

    private ProductBatch $batch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Resolution Store',
            'code' => 'RS-01',
            'is_active' => true,
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Resolution Tablets',
            'current_stock' => 10,
            'mrp' => 20.00,
            'sel_rate' => 18.00,
            'gst_percent' => 12.00,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'RES-01',
            'expiry_date' => '2027-12-31',
            'stock_qty' => 10,
            'mrp' => 20.00,
            'selling_rate' => 18.00,
        ]);
    }

    /** @return array<string, mixed> */
    private function cart(): array
    {
        return [
            'counter_code' => 'C01',
            'customer_name' => 'Walk-in Customer',
            'payment_mode' => 'Cash',
            'items' => [[
                'product_id' => $this->product->id,
                'batch_id' => $this->batch->id,
                'qty' => 1,
                'unit_price' => 18.00,
                'gst_percent' => 12.00,
            ]],
        ];
    }

    /**
     * What the idempotency door files for a bill: the route plus the request
     * body as the tenant middleware normalized it (store_id is injected there).
     */
    private function ledgerBody(): array
    {
        return [
            'route' => 'POST /api/invoices',
            'body' => $this->cart() + ['store_id' => $this->store->id],
        ];
    }

    private function bill(string $key): TestResponse
    {
        return $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->withHeader('X-Idempotency-Key', $key)
            ->postJson('/api/invoices', $this->cart());
    }

    private function writeStatus(string $key): TestResponse
    {
        return $this->getJson("/api/writes/{$key}", ['X-Store-Id' => (string) $this->store->id]);
    }

    /** Leave a real processing row behind, exactly as a killed worker would. */
    private function leaveAttemptRunning(string $key): void
    {
        try {
            app(IdempotencyLedger::class)->remember($this->store->id, $key, $this->ledgerBody(), function () {
                throw new \RuntimeException('worker killed mid-write');
            });
        } catch (\RuntimeException) {
            // The row stays in progress — that is the point.
        }
    }

    private function ageAttempt(string $key): void
    {
        DB::table('sync_idempotency_keys')
            ->where('store_id', $this->store->id)
            ->where('idempotency_key', $key)
            ->update(['processing_started_at' => now()->subMinutes(5)]);
    }

    public function test_a_saved_bill_is_reported_with_its_document(): void
    {
        $bill = $this->bill('res-saved');
        $bill->assertStatus(201);

        $this->writeStatus('res-saved')
            ->assertOk()
            ->assertJson([
                'status' => 'saved',
                'document' => [
                    'table' => 'invoices',
                    'id' => $bill->json('invoice.id'),
                    'number' => $bill->json('invoice.invoice_number'),
                ],
            ]);
    }

    public function test_a_bill_still_being_filed_tells_the_till_to_wait(): void
    {
        $this->leaveAttemptRunning('res-flight');

        $this->writeStatus('res-flight')->assertOk()->assertJson(['status' => 'in_progress']);

        $this->bill('res-flight')
            ->assertStatus(409)
            ->assertJsonPath('error', 'IDEMPOTENCY_IN_PROGRESS');

        $this->assertSame(0, Invoice::count());
        $this->assertEquals(10.0, (float) $this->batch->fresh()->stock_qty);
    }

    public function test_a_bill_that_landed_before_its_worker_died_is_replayed_from_the_document(): void
    {
        $first = $this->bill('res-orphan');
        $first->assertStatus(201);

        // The worker died before filing its verdict, though the bill committed.
        DB::table('sync_idempotency_keys')
            ->where('store_id', $this->store->id)
            ->where('idempotency_key', 'res-orphan')
            ->update([
                'status' => 'processing',
                'outcome' => 'in_progress',
                'response' => null,
                'processing_started_at' => now()->subMinutes(5),
            ]);

        $retry = $this->bill('res-orphan');
        $retry->assertOk();
        $this->assertTrue((bool) $retry->json('replayed'));
        $this->assertSame($first->json('invoice.id'), $retry->json('document_id'));

        $this->assertSame(1, Invoice::count());
        $this->assertEquals(9.0, (float) $this->batch->fresh()->stock_qty);
        $this->writeStatus('res-orphan')->assertOk()->assertJsonPath('status', 'saved');
    }

    public function test_a_stalled_attempt_without_a_document_retries_safely(): void
    {
        $this->leaveAttemptRunning('res-stalled');
        $this->ageAttempt('res-stalled');

        $retry = $this->bill('res-stalled');
        $retry->assertStatus(201);
        $this->assertMatchesRegularExpression('#^INV/\d{4}-\d{2}/0001$#', $retry->json('invoice.invoice_number'));

        $this->assertSame(1, Invoice::count());
        $this->assertEquals(9.0, (float) $this->batch->fresh()->stock_qty);
        $this->writeStatus('res-stalled')->assertOk()->assertJsonPath('status', 'saved');
    }

    public function test_a_refused_bill_reports_not_saved_and_the_key_stays_usable(): void
    {
        GstLockPeriod::create([
            'store_id' => $this->store->id,
            'period_month' => '2026-10',
            'is_locked' => true,
        ]);

        $this->withHeader('X-Store-Id', (string) $this->store->id)
            ->withHeader('X-Idempotency-Key', 'res-refused')
            ->postJson('/api/invoices', $this->cart() + ['invoice_date' => '2026-10-15'])
            ->assertStatus(422);

        $this->writeStatus('res-refused')
            ->assertOk()
            ->assertJson(['status' => 'not_saved', 'reason' => 'previous_attempt_failed']);

        $this->bill('res-refused')->assertStatus(201);
        $this->assertSame(1, Invoice::count());
    }
}
