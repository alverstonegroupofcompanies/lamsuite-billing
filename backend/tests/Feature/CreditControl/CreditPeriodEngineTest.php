<?php

namespace Tests\Feature\CreditControl;

use App\Models\CreditControlSetting;
use App\Models\CustomerPayment;
use App\Models\Invoice;
use App\Models\Party;
use App\Models\Store;
use App\Services\Credit\CreditControlService;
use App\Services\Payments\PaymentAllocationService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\TestCase;

class CreditPeriodEngineTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Party $customer;
    private CreditControlService $service;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Main Pharmacy',
            'code' => 'MAIN',
            'timezone' => 'Asia/Kolkata',
            'is_active' => true,
        ]);

        CreditControlSetting::create(array_merge(CreditControlSetting::defaultAttributes(), [
            'store_id' => $this->store->id,
            'credit_control_enabled' => true,
            'default_credit_days' => 30,
            'default_grace_days' => 15,
            'block_after_grace' => true,
            'min_overdue_amount' => 0,
            'reminder_days_before' => [3, 1],
        ]));

        $this->customer = Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'Apex Clinic',
            'phone' => '9876543210',
            'credit_limit' => 50000,
            'current_balance' => 0,
            'is_active' => true,
        ]);

        $this->service = app(CreditControlService::class);
    }

    private function makeInvoice(string $date, float $grandTotal, float $paid = 0, ?string $dueDate = null, string $status = 'issued', string $moduleKey = 'invoice'): Invoice
    {
        $creditDays = $this->service->effectiveCreditDays($this->store, $this->customer);
        $computedDue = $dueDate ?? Carbon::parse($date, 'Asia/Kolkata')->addDays($creditDays)->toDateString();

        return Invoice::create([
            'store_id' => $this->store->id,
            'module_key' => $moduleKey,
            'invoice_number' => 'INV-' . uniqid(),
            'invoice_date' => $date,
            'due_date' => $computedDue,
            'credit_days_applied' => $creditDays,
            'customer_id' => $this->customer->id,
            'customer_name' => $this->customer->name,
            'grand_total' => $grandTotal,
            'paid_amount' => $paid,
            'payment_mode' => $paid >= $grandTotal ? 'Cash' : 'Credit',
            'payment_status' => $paid >= $grandTotal ? 'paid' : ($paid > 0 ? 'partially_paid' : 'unpaid'),
            'status' => $status,
        ]);
    }

    public function test_worked_example_day_by_day_due_grace_and_block(): void
    {
        // Invoice dated 1 Dec, credit period 30 days -> due 31 Dec
        $inv = $this->makeInvoice('2026-12-01', 1000.00, 0.00);
        $this->assertSame('2026-12-31', $inv->due_date->toDateString());
        $this->assertSame(30, $inv->credit_days_applied);

        // 29 Dec: 2 days before due -> due_soon (within [3, 1] window)
        $s29 = $this->service->evaluateCustomer($this->store, $this->customer, Carbon::parse('2026-12-29', 'Asia/Kolkata'));
        $this->assertSame('due_soon', $s29['status']);
        $this->assertEquals(0.0, $s29['overdue_amount']);

        // 31 Dec: due today, not overdue yet
        $s31 = $this->service->evaluateCustomer($this->store, $this->customer, Carbon::parse('2026-12-31', 'Asia/Kolkata'));
        $this->assertSame('due_soon', $s31['status']);
        $this->assertEquals(0.0, $s31['overdue_amount']);

        // 1 Jan: overdue from 1 Jan (day 1 of 15-day grace)
        $sJan1 = $this->service->evaluateCustomer($this->store, $this->customer, Carbon::parse('2027-01-01', 'Asia/Kolkata'));
        $this->assertSame('overdue_in_grace', $sJan1['status']);
        $this->assertEquals(1000.0, $sJan1['overdue_amount']);
        $this->assertSame(1, $sJan1['days_overdue']);
        $this->assertSame(14, $sJan1['grace_days_left']);
        $this->assertSame('2027-01-16', $sJan1['block_starts_on']);

        // 15 Jan: last day of grace (ends 15 Jan)
        $sJan15 = $this->service->evaluateCustomer($this->store, $this->customer, Carbon::parse('2027-01-15', 'Asia/Kolkata'));
        $this->assertSame('overdue_in_grace', $sJan15['status']);
        $this->assertSame(15, $sJan15['days_overdue']);
        $this->assertSame(0, $sJan15['grace_days_left']);

        // 16 Jan: blocked from 16 Jan
        $sJan16 = $this->service->evaluateCustomer($this->store, $this->customer, Carbon::parse('2027-01-16', 'Asia/Kolkata'));
        $this->assertSame('blocked', $sJan16['status']);
        $this->assertEquals(1000.0, $sJan16['overdue_amount']);
        $this->assertSame('2026-12-31', $sJan16['oldest_due_date']);
    }

    public function test_zero_grace_days_blocks_day_after_due_date(): void
    {
        $this->customer->update(['grace_days' => 0]);
        $this->makeInvoice('2026-12-01', 500.00, 0.00);

        $sJan1 = $this->service->evaluateCustomer($this->store, $this->customer, Carbon::parse('2027-01-01', 'Asia/Kolkata'));
        $this->assertSame('blocked', $sJan1['status']);
    }

    public function test_changing_credit_days_does_not_alter_existing_invoice_due_date(): void
    {
        $inv1 = $this->makeInvoice('2026-12-01', 500.00, 0.00);
        $this->assertSame('2026-12-31', $inv1->due_date->toDateString());

        $this->customer->update(['credit_days' => 10]);
        $inv1->refresh();
        $this->assertSame('2026-12-31', $inv1->due_date->toDateString());

        $inv2 = $this->makeInvoice('2026-12-05', 500.00, 0.00);
        $this->assertSame('2026-12-15', $inv2->due_date->toDateString());
    }

    public function test_partial_advance_credit_note_cancelled_and_min_overdue_threshold(): void
    {
        $inv1 = $this->makeInvoice('2026-11-01', 1000.00, 0.00, '2026-12-01');
        $inv2 = $this->makeInvoice('2026-11-10', 500.00, 0.00, '2026-12-10');
        // Cancelled invoice must be excluded
        $this->makeInvoice('2026-10-01', 9000.00, 0.00, '2026-11-01', 'cancelled');

        $asOf = Carbon::parse('2027-01-10', 'Asia/Kolkata');

        // Allocate 600 explicitly to inv2 (leaves inv1=1000, inv2=0? No, inv2=500 + 100 unallocated advance)
        $payment = CustomerPayment::create([
            'store_id' => $this->store->id,
            'customer_id' => $this->customer->id,
            'amount' => 600.00,
            'payment_date' => '2027-01-05',
            'payment_mode' => 'Cash',
        ]);
        app(PaymentAllocationService::class)->allocateCustomerPayment(
            $payment->id,
            $this->store->id,
            $this->customer->id,
            600.00,
            [['invoice_id' => $inv2->id, 'amount' => 500.00]]
        );

        // Gross overdue = 1000 (inv1), unallocated advance = 100 -> Net overdue = 900
        $status = $this->service->evaluateCustomer($this->store, $this->customer, $asOf);
        $this->assertEquals(900.00, $status['overdue_amount']);
        $this->assertSame('blocked', $status['status']);

        // Credit note of 850 reduces net overdue to 50
        $this->makeInvoice('2027-01-08', 850.00, 0.00, '2027-01-08', 'issued', 'sales_return');
        $status2 = $this->service->evaluateCustomer($this->store, $this->customer, $asOf);
        $this->assertEquals(50.00, $status2['overdue_amount']);

        // Set min_overdue_amount = 100 -> 50 <= 100 so block lifts
        CreditControlSetting::where('store_id', $this->store->id)->update(['min_overdue_amount' => 100.00]);
        $status3 = $this->service->evaluateCustomer($this->store, $this->customer, $asOf);
        $this->assertSame('ok', $status3['status']);
    }

    public function test_never_block_flag_and_six_bucket_aging_reconciliation(): void
    {
        $asOf = Carbon::parse('2027-03-01', 'Asia/Kolkata');
        // Current (due 2027-03-10): 100.25
        $this->makeInvoice('2027-02-08', 100.25, 0.00, '2027-03-10');
        // 1-15 days (due 2027-02-20 -> 9 days): 200.50
        $this->makeInvoice('2027-01-21', 200.50, 0.00, '2027-02-20');
        // 16-30 days (due 2027-02-05 -> 24 days): 300.00
        $this->makeInvoice('2027-01-06', 300.00, 0.00, '2027-02-05');
        // 31-60 days (due 2027-01-15 -> 45 days): 400.75
        $this->makeInvoice('2026-12-16', 400.75, 0.00, '2027-01-15');
        // 61-90 days (due 2026-12-15 -> 76 days): 500.00
        $this->makeInvoice('2026-11-15', 500.00, 0.00, '2026-12-15');
        // >90 days (due 2026-11-15 -> 106 days): 600.10
        $this->makeInvoice('2026-10-16', 600.10, 0.00, '2026-11-15');

        $this->customer->update(['never_block' => true]);
        $status = $this->service->evaluateCustomer($this->store, $this->customer, $asOf);
        $this->assertNotSame('blocked', $status['status']);

        $aging = $this->service->agingBuckets($this->store->id, $asOf);
        $this->assertEquals(100.25, $aging['totals']['current']);
        $this->assertEquals(200.50, $aging['totals']['days_1_15']);
        $this->assertEquals(300.00, $aging['totals']['days_16_30']);
        $this->assertEquals(400.75, $aging['totals']['days_31_60']);
        $this->assertEquals(500.00, $aging['totals']['days_61_90']);
        $this->assertEquals(600.10, $aging['totals']['days_91_plus']);
        $this->assertEquals(2101.60, $aging['totals']['total_outstanding']);
    }
}
