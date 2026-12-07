<?php

namespace Tests\Feature\Numbering;

use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** T0.4 / PART 4: the pre-switch check refuses a store with unsent offline work. */
class OfflineFlushCheckTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Flush Store',
            'code' => 'FL-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
        ]);
    }

    private function seedSession(): void
    {
        DB::table('device_sessions')->insert([
            'store_id' => $this->store->id,
            'device_uuid' => 'dev-' . uniqid(),
            'session_id' => 'sess-' . uniqid(),
            'counter_code' => 'C01',
            'last_active_at' => now(),
            'is_active' => true,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    public function test_a_write_without_verdict_fails_the_check(): void
    {
        $this->seedSession();
        DB::table('sync_idempotency_keys')->insert([
            'store_id' => $this->store->id,
            'idempotency_key' => 'key-pending-1',
            'entity_type' => 'sales_invoice',
            'request_hash' => hash('sha256', 'body'),
            'status' => 'processing',
            'outcome' => 'in_progress',
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->artisan('offline:flush-check', ['--store' => $this->store->id])
            ->expectsOutputToContain('key-pending-1')
            ->assertExitCode(1);
    }

    public function test_a_clean_store_passes(): void
    {
        $this->seedSession();

        $this->artisan('offline:flush-check', ['--store' => $this->store->id])->assertExitCode(0);
    }
}
