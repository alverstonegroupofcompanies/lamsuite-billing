<?php

namespace Tests\Feature\Numbering;

use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** ONL-004: the till asks what happened before it retries. */
class WriteStatusTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Status Store',
            'code' => 'WS-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
        ]);

        $this->actAsClaimedCounterOfRequestedStore();
    }

    private function ledgerRow(array $overrides = []): void
    {
        DB::table('sync_idempotency_keys')->insert(array_merge([
            'store_id' => $this->store->id,
            'idempotency_key' => 'key-' . uniqid(),
            'entity_type' => 'invoice',
            'request_hash' => hash('sha256', 'body'),
            'response' => null,
            'status' => 'completed',
            'outcome' => 'saved',
            'document_table' => 'invoices',
            'document_id' => 1,
            'document_number' => 'INV/2026-27/0001',
            'processing_started_at' => null,
            'created_at' => now(),
            'updated_at' => now(),
        ], $overrides));
    }

    private function invoice(int $id = 1): void
    {
        DB::table('invoices')->insert([
            'id' => $id,
            'store_id' => $this->store->id,
            'invoice_number' => 'INV/2026-27/' . str_pad((string) $id, 4, '0', STR_PAD_LEFT),
            'invoice_date' => '2026-05-10',
            'status' => 'completed',
            'grand_total' => 100,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function writeStatus(string $key): \Illuminate\Testing\TestResponse
    {
        return $this->getJson("/api/writes/{$key}", ['X-Store-Id' => $this->store->id]);
    }

    public function test_an_unknown_key_is_not_saved(): void
    {
        $this->writeStatus('never-seen')
            ->assertOk()
            ->assertJson(['status' => 'not_saved', 'reason' => 'unknown_key']);
    }

    public function test_a_saved_write_returns_its_document(): void
    {
        $this->invoice();
        $this->ledgerRow(['idempotency_key' => 'key-saved']);

        $this->writeStatus('key-saved')
            ->assertOk()
            ->assertJson([
                'status' => 'saved',
                'document' => [
                    'kind' => 'invoice',
                    'table' => 'invoices',
                    'id' => 1,
                    'number' => 'INV/2026-27/0001',
                ],
            ]);
    }

    public function test_a_fresh_processing_row_is_in_progress(): void
    {
        $this->ledgerRow([
            'idempotency_key' => 'key-running',
            'status' => 'processing',
            'outcome' => null,
            'processing_started_at' => now()->subSeconds(10),
        ]);

        $this->writeStatus('key-running')->assertOk()->assertJson(['status' => 'in_progress']);
    }

    public function test_a_stale_processing_row_with_a_document_resolves_to_saved(): void
    {
        $this->invoice(7);
        $this->ledgerRow([
            'idempotency_key' => 'key-orphan-saved',
            'status' => 'processing',
            'outcome' => null,
            'document_id' => 7,
            'processing_started_at' => now()->subMinutes(5),
        ]);

        $this->writeStatus('key-orphan-saved')->assertOk()->assertJson(['status' => 'saved']);
        $this->assertSame('completed', DB::table('sync_idempotency_keys')->where('idempotency_key', 'key-orphan-saved')->value('status'));
    }

    public function test_a_stale_processing_row_without_a_document_resolves_to_not_saved(): void
    {
        $this->ledgerRow([
            'idempotency_key' => 'key-orphan-lost',
            'status' => 'processing',
            'outcome' => null,
            'document_id' => 999,
            'processing_started_at' => now()->subMinutes(5),
        ]);

        $this->writeStatus('key-orphan-lost')
            ->assertOk()
            ->assertJson(['status' => 'not_saved', 'reason' => 'attempt_interrupted']);
    }

    public function test_a_failed_row_is_not_saved(): void
    {
        $this->ledgerRow([
            'idempotency_key' => 'key-failed',
            'status' => 'failed',
            'outcome' => 'not_saved',
        ]);

        $this->writeStatus('key-failed')
            ->assertOk()
            ->assertJson(['status' => 'not_saved', 'reason' => 'previous_attempt_failed']);
    }

    public function test_another_stores_key_is_never_revealed(): void
    {
        $other = Store::create(['name' => 'Other', 'code' => 'OT-01', 'state_code' => '32', 'is_active' => true, 'version' => 1]);

        DB::table('sync_idempotency_keys')->insert([
            'store_id' => $other->id,
            'idempotency_key' => 'key-other',
            'entity_type' => 'invoice',
            'request_hash' => hash('sha256', 'body'),
            'status' => 'completed',
            'outcome' => 'saved',
            'document_table' => 'invoices',
            'document_id' => 1,
            'document_number' => 'SECRET/0001',
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->writeStatus('key-other')
            ->assertOk()
            ->assertJson(['status' => 'not_saved', 'reason' => 'unknown_key'])
            ->assertJsonMissing(['SECRET/0001']);
    }
}
