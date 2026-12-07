<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use App\Models\Counter;
use App\Models\Notification;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class DailyJobsTest extends TestCase
{
    use RefreshDatabase;

    public function test_daily_reconciliation_and_connection_event_pruning(): void
    {
        $store = Store::create([
            'name' => 'Daily Jobs Store',
            'code' => 'DLY-01',
            'is_active' => true,
            'version' => 1,
        ]);

        $counter = Counter::create([
            'store_id' => $store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Till 1',
            'status' => Counter::STATUS_ACTIVE,
        ]);

        DB::table('counter_connection_events')->insert([
            [
                'store_id' => $store->id,
                'counter_id' => $counter->id,
                'kind' => 'dropped',
                'detail' => json_encode([]),
                'occurred_at' => now()->subDays(40),
                'created_at' => now()->subDays(40),
            ],
            [
                'store_id' => $store->id,
                'counter_id' => $counter->id,
                'kind' => 'reconnected',
                'detail' => json_encode([]),
                'occurred_at' => now()->subDays(2),
                'created_at' => now()->subDays(2),
            ],
        ]);

        $this->artisan('reconcile:daily', ['--store' => $store->id])
            ->assertExitCode(0);

        $this->assertTrue(
            AuditLog::where('store_id', $store->id)
                ->where('action', 'daily_reconciliation')
                ->exists()
        );

        $this->artisan('connection-events:prune', ['--days' => 30])
            ->assertExitCode(0);

        $this->assertSame(1, DB::table('counter_connection_events')->count());
        $this->assertSame('reconnected', DB::table('counter_connection_events')->value('kind'));
    }

    public function test_numbering_gaps_alert_creates_notification_on_hole(): void
    {
        $store = Store::create([
            'name' => 'Gap Alert Store',
            'code' => 'GAP-01',
            'is_active' => true,
            'version' => 1,
        ]);

        DB::table('document_sequences')->insert([
            'store_id' => $store->id,
            'doc_type' => 'sales_invoice',
            'financial_year' => '26-27',
            'prefix' => 'INV/2627/',
            'padding' => 6,
            'start_number' => 1,
            'next_number' => 3,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        // Only number 1 exists, number 2 is missing -> gap!
        DB::table('document_numbers')->insert([
            'store_id' => $store->id,
            'doc_type' => 'sales_invoice',
            'financial_year' => '26-27',
            'serial' => 1,
            'number' => 'INV/2627/000001',
            'document_table' => 'invoices',
            'document_id' => 1,
            'document_date' => now()->toDateString(),
            'status' => 'issued',
            'issued_at' => now(),
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->artisan('numbering:gaps', ['--store' => $store->id, '--alert' => true])
            ->assertExitCode(1);

        $this->assertTrue(
            Notification::where('store_id', $store->id)
                ->where('type', 'numbering_gap')
                ->exists()
        );
    }
}
