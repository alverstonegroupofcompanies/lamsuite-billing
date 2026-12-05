<?php

namespace Tests\Feature\Numbering;

use App\Services\Sync\IdempotencyKeyConflict;
use App\Services\Sync\IdempotencyLedger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** ONL-004 / R3: one verdict per key, and a failed attempt can be retried. */
class IdempotencyLedgerTest extends TestCase
{
    use RefreshDatabase;

    private int $storeId;

    protected function setUp(): void
    {
        parent::setUp();

        $this->storeId = (int) DB::table('stores')->insertGetId([
            'name' => 'Ledger Store',
            'code' => 'LD-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    public function test_a_completed_key_records_saved_and_its_document(): void
    {
        $ledger = app(IdempotencyLedger::class);

        $verdict = $ledger->remember($this->storeId, 'key-1', ['entity_type' => 'invoice'], function () {
            return [
                'success' => true,
                'verdict' => ['entity_type' => 'invoice', 'entity_id' => 15],
                'document_table' => 'invoices',
                'document_id' => 15,
                'document_number' => 'INV/2026-27/0001',
            ];
        });

        $this->assertTrue($verdict['success']);

        $row = DB::table('sync_idempotency_keys')->first();
        $this->assertSame('completed', $row->status);
        $this->assertSame('saved', $row->outcome);
        $this->assertSame('invoices', $row->document_table);
        $this->assertSame(15, (int) $row->document_id);
        $this->assertSame('INV/2026-27/0001', $row->document_number);
    }

    public function test_a_replay_returns_the_original_verdict_without_running_again(): void
    {
        $ledger = app(IdempotencyLedger::class);
        $calls = 0;

        $resolve = function () use (&$calls) {
            $calls++;

            return ['success' => true, 'verdict' => ['entity_type' => 'invoice', 'entity_id' => 1]];
        };

        $ledger->remember($this->storeId, 'key-2', ['entity_type' => 'invoice'], $resolve);
        $second = $ledger->remember($this->storeId, 'key-2', ['entity_type' => 'invoice'], $resolve);

        $this->assertSame(1, $calls);
        $this->assertTrue($second['success']);
    }

    public function test_a_different_body_under_the_same_key_is_a_conflict(): void
    {
        $ledger = app(IdempotencyLedger::class);
        $ledger->remember($this->storeId, 'key-3', ['entity_type' => 'invoice', 'amount' => 10], fn () => ['success' => true]);

        $this->expectException(IdempotencyKeyConflict::class);

        $ledger->remember($this->storeId, 'key-3', ['entity_type' => 'invoice', 'amount' => 99], fn () => ['success' => true]);
    }

    public function test_an_attempt_without_a_verdict_stays_in_progress_until_it_is_settled(): void
    {
        $ledger = app(IdempotencyLedger::class);

        try {
            $ledger->remember($this->storeId, 'key-4', ['entity_type' => 'invoice'], function () {
                throw new \RuntimeException('database went away');
            });
            $this->fail('The resolver failure should have surfaced.');
        } catch (\RuntimeException $e) {
            $this->assertSame('database went away', $e->getMessage());
        }

        $row = DB::table('sync_idempotency_keys')->first();
        $this->assertSame('processing', $row->status);
        $this->assertSame('in_progress', $row->outcome);
        $this->assertNotNull($row->processing_started_at);

        // While the attempt is fresh, a retry is refused rather than doubled.
        try {
            $ledger->remember($this->storeId, 'key-4', ['entity_type' => 'invoice'], fn () => ['success' => true]);
            $this->fail('A fresh in-progress key should not run again.');
        } catch (IdempotencyKeyConflict $e) {
            $this->assertSame('IDEMPOTENCY_IN_PROGRESS', $e->codeName);
        }

        // Once stalled, the same key files again (no document ever landed).
        DB::table('sync_idempotency_keys')->update(['processing_started_at' => now()->subMinutes(5)]);

        $retry = $ledger->remember($this->storeId, 'key-4', ['entity_type' => 'invoice'], fn () => ['success' => true]);

        $this->assertTrue($retry['success']);
        $this->assertSame('completed', DB::table('sync_idempotency_keys')->first()->status);
    }

    public function test_mark_document_points_a_completed_key_at_its_row(): void
    {
        $ledger = app(IdempotencyLedger::class);
        $ledger->remember($this->storeId, 'key-5', ['entity_type' => 'invoice'], fn () => ['success' => true]);

        $ledger->markDocument($this->storeId, 'key-5', 'invoices', 42, 'INV/2026-27/0042');

        $row = DB::table('sync_idempotency_keys')->first();
        $this->assertSame('invoices', $row->document_table);
        $this->assertSame(42, (int) $row->document_id);
        $this->assertSame('INV/2026-27/0042', $row->document_number);
    }
}
