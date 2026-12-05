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

    private function seedSession(int $pending, int $unsynced = 0): void
    {
        DB::table('device_sessions')->insert([
            'store_id' => $this->store->id,
            'device_uuid' => 'dev-' . uniqid(),
            'session_id' => 'sess-' . uniqid(),
            'counter_code' => 'C01',
            'sync_pending' => $pending,
            'unsynced_items_count' => $unsynced,
            'sync_reported_at' => now(),
            'last_active_at' => now(),
            'is_active' => true,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    public function test_a_counter_with_unsent_work_fails_the_check(): void
    {
        $this->seedSession(3);

        $this->artisan('offline:flush-check', ['--store' => $this->store->id])
            ->expectsOutputToContain('C01')
            ->assertExitCode(1);
    }

    public function test_unsynced_items_also_fail_the_check(): void
    {
        $this->seedSession(0, 2);

        $this->artisan('offline:flush-check', ['--store' => $this->store->id])->assertExitCode(1);
    }

    public function test_a_clean_store_passes(): void
    {
        $this->seedSession(0);

        $this->artisan('offline:flush-check', ['--store' => $this->store->id])->assertExitCode(0);
    }
}
