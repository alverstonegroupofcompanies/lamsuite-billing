<?php

namespace Tests\Feature\Numbering;

use App\Models\SyncIdempotencyKey;
use App\Services\Sync\IdempotencyLedger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T2.2 / ONL-004: a worker killed mid-write leaves a row the status read can
 * settle — saved if the document landed, not saved if it never did — and a
 * stalled key files again only when nothing was saved.
 */
class LedgerCrashRowTest extends TestCase
{
    use RefreshDatabase;

    private int $storeId;
    private int $productId;

    protected function setUp(): void
    {
        parent::setUp();

        $this->storeId = (int) DB::table('stores')->insertGetId([
            'name' => 'Crash Store',
            'code' => 'CR-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->productId = (int) DB::table('products')->insertGetId([
            'store_id' => $this->storeId,
            'name' => 'Crash Product',
            'mrp' => 10,
            'is_active' => true,
            'current_stock' => 0,
            'version' => 1,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    public function test_a_stalled_key_whose_document_landed_becomes_saved(): void
    {
        $this->seedRow('crash-saved', now()->subMinutes(5), 'products', $this->productId);

        $ledger = app(IdempotencyLedger::class);
        $verdict = $ledger->remember($this->storeId, 'crash-saved', $this->body(), function () {
            $this->fail('A saved key must replay instead of running its resolver again.');
        });

        $this->assertTrue($verdict['success']);
        $this->assertTrue($verdict['replayed']);
        $this->assertSame($this->productId, $verdict['document_id']);

        $row = SyncIdempotencyKey::where('store_id', $this->storeId)->where('idempotency_key', 'crash-saved')->first();
        $this->assertSame('completed', $row->status);
        $this->assertSame('saved', $row->outcome);
        $this->assertNull($row->processing_started_at);
    }

    public function test_a_stalled_key_with_no_document_files_again_under_the_same_key(): void
    {
        $this->seedRow('crash-lost', now()->subMinutes(5), null, null);

        $calls = 0;
        $verdict = app(IdempotencyLedger::class)->remember(
            $this->storeId,
            'crash-lost',
            $this->body(),
            function () use (&$calls) {
                $calls++;

                return ['success' => true, 'document_table' => 'products', 'document_id' => $this->productId];
            }
        );

        $this->assertSame(1, $calls);
        $this->assertTrue($verdict['success']);
        $this->assertSame('saved', DB::table('sync_idempotency_keys')->first()->outcome);
    }

    public function test_a_stalled_key_with_a_changed_body_is_still_a_conflict(): void
    {
        $this->seedRow('crash-body', now()->subMinutes(5), null, null);

        $this->expectException(\App\Services\Sync\IdempotencyKeyConflict::class);

        app(IdempotencyLedger::class)->remember(
            $this->storeId,
            'crash-body',
            ['entity_type' => 'invoice', 'amount' => 999],
            fn () => ['success' => true]
        );
    }

    private function body(): array
    {
        return ['entity_type' => 'invoice', 'amount' => 10];
    }

    private function seedRow(string $key, \DateTimeInterface $startedAt, ?string $table, ?int $documentId): void
    {
        $hash = $this->hashOf($this->body());

        DB::table('sync_idempotency_keys')->insert([
            'store_id' => $this->storeId,
            'idempotency_key' => $key,
            'request_hash' => $hash,
            'status' => 'processing',
            'outcome' => 'in_progress',
            'document_table' => $table,
            'document_id' => $documentId,
            'processing_started_at' => $startedAt,
            'created_at' => $startedAt,
            'updated_at' => $startedAt,
        ]);
    }

    /** The ledger hashes a canonical form; the same array in the same order matches. */
    private function hashOf(array $body): string
    {
        $ref = new \ReflectionMethod(IdempotencyLedger::class, 'canonical');
        $ref->setAccessible(true);

        return hash('sha256', $ref->invoke(app(IdempotencyLedger::class), $body));
    }
}
