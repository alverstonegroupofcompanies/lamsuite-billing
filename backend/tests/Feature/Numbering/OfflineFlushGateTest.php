<?php

namespace Tests\Feature\Numbering;

use App\Models\Store;
use App\Services\Sync\OfflineFlushGate;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * T7.4 — a store that still owes work keeps its old numbering.
 *
 * An offline item, or a write the server started and never answered, can still turn
 * into a document after the switch — which is how one serial ends up on two bills.
 * `offline:flush-check` lists those items and `numbering:migrate` refuses the store
 * that has them, whole, with the rows named.
 */
class OfflineFlushGateTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Gated Store',
            'code' => 'GATE-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
        ]);
    }

    private function invoice(string $number): int
    {
        return DB::table('invoices')->insertGetId([
            'store_id' => $this->store->id,
            'module_key' => 'invoice',
            'invoice_number' => $number,
            'invoice_date' => '2026-11-20',
            'grand_total' => 100,
            'status' => 'issued',
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function tillQueue(int $storeId, string $counterCode, int $pending): void
    {
        DB::table('device_sessions')->insert([
            'store_id' => $storeId,
            'device_uuid' => 'dev-' . uniqid(),
            'session_id' => 'sess-' . uniqid(),
            'counter_code' => $counterCode,
            'sync_pending' => $pending,
            'unsynced_items_count' => 0,
            'sync_reported_at' => now(),
            'last_active_at' => now(),
            'is_active' => true,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    /** @param array<string, mixed> $attributes */
    private function write(array $attributes): void
    {
        DB::table('sync_idempotency_keys')->insert(array_merge([
            'store_id' => $this->store->id,
            'idempotency_key' => 'key-' . uniqid(),
            'entity_type' => 'sales_invoice',
            'request_hash' => hash('sha256', 'body'),
            'status' => 'processing',
            'created_at' => now(),
            'updated_at' => now(),
        ], $attributes));
    }

    /** @return array{exit:int, output:string} */
    private function migrate(array $options = []): array
    {
        $exit = Artisan::call('numbering:migrate', array_merge([
            '--store' => $this->store->id,
            '--dry-run' => 'false',
        ], $options));

        return ['exit' => $exit, 'output' => (string) Artisan::output()];
    }

    public function test_a_till_that_still_holds_items_holds_the_store_back(): void
    {
        $this->invoice('INV-0010');
        $this->tillQueue((int) $this->store->id, 'C01', 3);

        $run = $this->migrate();

        $this->assertSame(1, $run['exit']);
        $this->assertStringContainsString('C01', $run['output']);
        $this->assertStringContainsString('till_queue', $run['output']);
        $this->assertStringContainsString('flush the till', $run['output']);
        $this->assertSame(0, DB::table('document_numbers')->count());
        $this->assertSame(0, DB::table('document_sequences')->count());
    }

    public function test_a_write_the_server_never_answered_holds_the_store_back(): void
    {
        $this->invoice('INV-0011');
        $this->write(['idempotency_key' => 'key-stuck', 'outcome' => 'in_progress']);

        $run = $this->migrate();

        $this->assertSame(1, $run['exit']);
        $this->assertStringContainsString('write_without_verdict', $run['output']);
        $this->assertStringContainsString('key-stuck', $run['output']);
        $this->assertStringContainsString('/api/writes/key-stuck', $run['output']);
        $this->assertSame(0, DB::table('document_numbers')->count());
    }

    public function test_a_write_the_server_answered_is_not_outstanding(): void
    {
        $this->invoice('INV-0012');
        $this->write(['status' => 'completed', 'outcome' => 'saved']);
        $this->write(['status' => 'failed', 'outcome' => 'not_saved']);

        $run = $this->migrate();

        $this->assertSame(0, $run['exit'], $run['output']);
        $this->assertSame(1, DB::table('document_numbers')->count());
        $this->assertSame(13, (int) DB::table('document_sequences')->value('next_number'));
    }

    public function test_a_clean_store_switches(): void
    {
        $this->invoice('INV-0020');
        $this->tillQueue((int) $this->store->id, 'C01', 0);

        $run = $this->migrate();

        $this->assertSame(0, $run['exit'], $run['output']);
        $this->assertSame(1, DB::table('document_numbers')->count());
    }

    public function test_another_stores_outstanding_work_does_not_hold_this_one(): void
    {
        $other = Store::create(['name' => 'Other Store', 'code' => 'GATE-02', 'is_active' => true]);

        $this->invoice('INV-0030');
        $this->tillQueue((int) $other->id, 'C09', 5);

        $run = $this->migrate();

        $this->assertSame(0, $run['exit'], $run['output']);
        $this->assertSame([], $this->gate()->unresolved((int) $this->store->id));
        $this->assertCount(1, $this->gate()->unresolved((int) $other->id));
    }

    public function test_the_plan_is_still_readable_while_the_store_is_blocked(): void
    {
        $this->invoice('INV-0040');
        $this->tillQueue((int) $this->store->id, 'C01', 2);

        $exit = Artisan::call('numbering:migrate', ['--store' => $this->store->id]);
        $output = (string) Artisan::output();

        $this->assertSame(0, $exit, $output);
        $this->assertStringContainsString('dry run', strtolower($output));
        $this->assertSame(0, DB::table('document_numbers')->count());
    }

    public function test_the_flush_check_lists_both_kinds_of_outstanding_work(): void
    {
        $this->tillQueue((int) $this->store->id, 'C01', 4);
        $this->write(['idempotency_key' => 'key-open', 'status' => 'processing']);

        $exit = Artisan::call('offline:flush-check', ['--store' => $this->store->id]);
        $output = (string) Artisan::output();

        $this->assertSame(1, $exit);
        $this->assertStringContainsString('C01', $output);
        $this->assertStringContainsString('key-open', $output);
        $this->assertStringContainsString('2 outstanding item(s)', $output);
    }

    public function test_the_flush_check_passes_a_store_that_owes_nothing(): void
    {
        $this->tillQueue((int) $this->store->id, 'C01', 0);
        $this->write(['status' => 'completed', 'outcome' => 'saved']);

        $exit = Artisan::call('offline:flush-check', ['--store' => $this->store->id]);
        $output = (string) Artisan::output();

        $this->assertSame(0, $exit, $output);
        $this->assertStringContainsString('No counter reports unsent offline work', $output);
    }

    private function gate(): OfflineFlushGate
    {
        return app(OfflineFlushGate::class);
    }
}
