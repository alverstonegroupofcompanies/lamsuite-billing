<?php

namespace Tests\Feature\CreditControl;

use App\Models\CreditControlSetting;
use App\Models\Invoice;
use App\Models\Party;
use App\Models\Store;
use App\Services\Credit\CreditControlService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class CreditControlScaleTest extends TestCase
{
    use RefreshDatabase;

    public function test_sweep_processes_customers_in_bounded_queries_without_n_plus_one(): void
    {
        $store = Store::create([
            'name' => 'Scale Store',
            'code' => 'SCALE',
            'timezone' => 'Asia/Kolkata',
            'is_active' => true,
        ]);

        CreditControlSetting::create(array_merge(CreditControlSetting::defaultAttributes(), [
            'store_id' => $store->id,
            'credit_control_enabled' => true,
            'default_credit_days' => 30,
            'default_grace_days' => 15,
        ]));

        $now = now();
        $parties = [];
        for ($i = 1; $i <= 600; $i++) {
            $parties[] = [
                'store_id' => $store->id,
                'type' => 'customer',
                'name' => "Customer {$i}",
                'phone' => sprintf('90000%05d', $i),
                'credit_limit' => 10000,
                'current_balance' => 100,
                'is_active' => true,
                'credit_status' => 'ok',
                'created_at' => $now,
                'updated_at' => $now,
            ];
        }
        DB::table('parties')->insert($parties);

        $customerIds = Party::where('store_id', $store->id)->pluck('id')->all();
        $invoices = [];
        foreach (array_slice($customerIds, 0, 200) as $idx => $cid) {
            $invoices[] = [
                'store_id' => $store->id,
                'module_key' => 'invoice',
                'invoice_number' => 'INV-SC-' . ($idx + 1),
                'invoice_date' => '2026-11-01',
                'due_date' => '2026-12-01',
                'credit_days_applied' => 30,
                'customer_id' => $cid,
                'customer_name' => 'Customer',
                'grand_total' => 500,
                'paid_amount' => 0,
                'payment_mode' => 'Credit',
                'payment_status' => 'unpaid',
                'status' => 'issued',
                'created_at' => $now,
                'updated_at' => $now,
            ];
        }
        DB::table('invoices')->insert($invoices);

        DB::enableQueryLog();
        $summary = app(CreditControlService::class)->recalculateStoreStatuses(
            $store,
            Carbon::parse('2026-12-20', 'Asia/Kolkata')
        );
        $queryCount = count(DB::getQueryLog());
        DB::disableQueryLog();

        $this->assertSame(200, $summary['blocked']);
        $this->assertSame(400, $summary['ok']);
        // Bounded set-based queries (not 600+ per-customer queries)
        $this->assertLessThan(25, $queryCount);
    }
}
