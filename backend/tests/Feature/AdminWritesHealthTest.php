<?php

namespace Tests\Feature;

use App\Models\Counter;
use App\Models\DeviceSession;
use App\Models\Store;
use App\Models\SyncIdempotencyKey;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class AdminWritesHealthTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private User $admin;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Health Test Store',
            'code' => 'HLT-01',
            'is_active' => true,
            'version' => 1,
        ]);

        $this->admin = User::create([
            'name' => 'Store Owner',
            'email' => 'owner@health.in',
            'password' => bcrypt('password123'),
            'role' => 'store_owner',
            'store_id' => $this->store->id,
        ]);
    }

    public function test_admin_writes_lists_failed_and_uncertain_saves(): void
    {
        SyncIdempotencyKey::create([
            'store_id' => $this->store->id,
            'idempotency_key' => 'k-fail-1',
            'entity_type' => 'sales_invoice',
            'request_hash' => hash('sha256', 'a'),
            'status' => 'failed',
            'outcome' => 'not_saved',
            'response' => ['message' => 'Insufficient batch stock'],
        ]);

        SyncIdempotencyKey::create([
            'store_id' => $this->store->id,
            'idempotency_key' => 'k-uncertain-1',
            'entity_type' => 'sales_invoice',
            'request_hash' => hash('sha256', 'b'),
            'status' => 'processing',
            'outcome' => 'in_progress',
            'processing_started_at' => now(),
        ]);

        $res = $this->actingAs($this->admin, 'sanctum')
            ->getJson("/api/admin/writes?store_id={$this->store->id}&status=failed")
            ->assertOk();

        $this->assertSame(1, $res->json('summary.failed'));
        $this->assertSame(1, $res->json('summary.in_progress'));
        $this->assertSame('k-fail-1', $res->json('data.0.idempotency_key'));
        $this->assertSame('Insufficient batch stock', $res->json('data.0.reason'));
    }

    public function test_admin_connection_health_and_heartbeat_telemetry(): void
    {
        $counter = Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Front Till',
            'status' => Counter::STATUS_ACTIVE,
        ]);

        DeviceSession::create([
            'store_id' => $this->store->id,
            'counter_id' => $counter->id,
            'counter_code' => 'C01',
            'device_uuid' => 'dev-c01',
            'session_id' => 'sess-c01',
            'status' => 'active',
            'is_active' => true,
            'latency_ms' => 145,
            'last_error_code' => 'TIMEOUT',
            'last_error_at' => now()->subMinutes(5),
            'last_active_at' => now(),
            'login_time' => now()->subHour(),
        ]);

        DB::table('counter_connection_events')->insert([
            'store_id' => $this->store->id,
            'counter_id' => $counter->id,
            'kind' => 'dropped',
            'detail' => json_encode(['reason' => 'network_timeout']),
            'occurred_at' => now()->subMinutes(5),
            'created_at' => now()->subMinutes(5),
        ]);

        $res = $this->actingAs($this->admin, 'sanctum')
            ->getJson("/api/admin/connection-health?store_id={$this->store->id}")
            ->assertOk();

        $this->assertSame('C01', $res->json('counters.0.counter_code'));
        $this->assertSame(145, $res->json('counters.0.latency_ms'));
        $this->assertSame('TIMEOUT', $res->json('counters.0.last_error_code'));
        $this->assertSame('dropped', $res->json('events.0.kind'));

        $upgrade = $this->actingAs($this->admin, 'sanctum')
            ->getJson("/api/admin/upgrade-status?store_id={$this->store->id}")
            ->assertOk();
        $this->assertTrue($upgrade->json('ready_for_cutover'));
    }
}
