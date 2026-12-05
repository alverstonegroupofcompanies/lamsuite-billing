<?php

namespace Tests\Feature\Numbering;

use App\Models\SyncIdempotencyKey;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T2.2 / ONL-004: the reaper settles writes nobody is holding any more, using
 * the document's existence as the truth. A fresh attempt is left alone.
 */
class LedgerReaperTest extends TestCase
{
    use RefreshDatabase;

    private int $storeId;
    private int $productId;

    protected function setUp(): void
    {
        parent::setUp();

        $this->storeId = (int) DB::table('stores')->insertGetId([
            'name' => 'Reaper Store',
            'code' => 'RP-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->productId = (int) DB::table('products')->insertGetId([
            'store_id' => $this->storeId,
            'name' => 'Reaper Product',
            'mrp' => 10,
            'is_active' => true,
            'current_stock' => 0,
            'version' => 1,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    public function test_the_reaper_settles_stalled_rows_from_their_documents(): void
    {
        $this->seedRow('stalled-saved', now()->subMinutes(10), 'products', $this->productId);
        $this->seedRow('stalled-lost', now()->subMinutes(10), null, null);
        $this->seedRow('stalled-pending-table', now()->subMinutes(10), 'pending', 0);
        $this->seedRow('fresh', now(), null, null);

        $this->artisan('writes:reap')->assertExitCode(0);

        $saved = $this->row('stalled-saved');
        $this->assertSame('completed', $saved->status);
        $this->assertSame('saved', $saved->outcome);

        $lost = $this->row('stalled-lost');
        $this->assertSame('failed', $lost->status);
        $this->assertSame('not_saved', $lost->outcome);

        $pending = $this->row('stalled-pending-table');
        $this->assertSame('failed', $pending->status);

        $fresh = $this->row('fresh');
        $this->assertSame('processing', $fresh->status);
        $this->assertSame('in_progress', $fresh->outcome);
    }

    public function test_the_cutoff_can_be_set_for_a_store(): void
    {
        $this->seedRow('other-store', now()->subMinutes(5), null, null);

        $this->artisan('writes:reap', ['--store' => $this->storeId + 1])->assertExitCode(0);
        $this->assertSame('processing', $this->row('other-store')->status);

        $this->artisan('writes:reap', ['--store' => $this->storeId])->assertExitCode(0);
        $this->assertSame('failed', $this->row('other-store')->status);
    }

    private function row(string $key): SyncIdempotencyKey
    {
        return SyncIdempotencyKey::where('store_id', $this->storeId)->where('idempotency_key', $key)->firstOrFail();
    }

    private function seedRow(string $key, \DateTimeInterface $startedAt, ?string $table, ?int $documentId): void
    {
        DB::table('sync_idempotency_keys')->insert([
            'store_id' => $this->storeId,
            'idempotency_key' => $key,
            'request_hash' => str_repeat('a', 64),
            'status' => 'processing',
            'outcome' => 'in_progress',
            'document_table' => $table,
            'document_id' => $documentId,
            'processing_started_at' => $startedAt,
            'created_at' => $startedAt,
            'updated_at' => $startedAt,
        ]);
    }
}
