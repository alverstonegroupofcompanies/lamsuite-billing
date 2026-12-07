<?php

namespace Tests\Feature\CreditControl;

use App\Models\AuditLog;
use App\Models\Counter;
use App\Models\CreditControlSetting;
use App\Models\Invoice;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class CreditOverrideTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Counter $counter;
    private User $cashier;
    private User $manager;
    private Party $customer;
    private Product $product;
    private ProductBatch $batch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Override Store',
            'code' => 'OVR1',
            'timezone' => 'Asia/Kolkata',
            'state_code' => '32',
            'tax_mode' => 'exclusive',
            'gst_type' => 'regular',
            'is_active' => true,
        ]);

        $this->counter = Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Counter 01',
            'status' => 'active',
            'device_uuid' => 'uuid_ovr_c01',
        ]);

        $this->cashier = User::create([
            'store_id' => $this->store->id,
            'name' => 'Cashier',
            'email' => 'cashier@ovr.test',
            'password' => bcrypt('secret'),
            'role' => 'cashier',
            'pin_hash' => bcrypt('1111'),
            'is_active' => true,
        ]);

        $this->manager = User::create([
            'store_id' => $this->store->id,
            'name' => 'Manager Bob',
            'email' => 'manager@ovr.test',
            'password' => bcrypt('secret'),
            'role' => 'manager',
            'pin_hash' => bcrypt('9999'),
            'is_active' => true,
        ]);

        CreditControlSetting::create(array_merge(CreditControlSetting::defaultAttributes(), [
            'store_id' => $this->store->id,
            'credit_control_enabled' => true,
            'default_credit_days' => 30,
            'default_grace_days' => 15,
            'block_after_grace' => true,
            'allow_override' => true,
            'override_approver_roles' => ['store_owner', 'admin', 'manager'],
            'override_reason_required' => true,
        ]));

        $this->customer = Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'Overdue Customer',
            'phone' => '9111222333',
            'credit_limit' => 50000,
            'current_balance' => 1000,
            'is_active' => true,
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Amoxicillin',
            'sku' => 'AMOX',
            'mrp' => 100,
            'sel_rate' => 100,
            'gst_percent' => 0,
            'units_per_pack' => 1,
            'current_stock' => 100,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'BCH-OVR-1',
            'expiry_date' => '2028-12-31',
            'stock_qty' => 100,
            'mrp' => 100,
            'selling_rate' => 100,
        ]);

        Invoice::create([
            'store_id' => $this->store->id,
            'module_key' => 'invoice',
            'invoice_number' => 'INV-OVR-0',
            'invoice_date' => now('Asia/Kolkata')->subDays(60)->toDateString(),
            'due_date' => now('Asia/Kolkata')->subDays(30)->toDateString(),
            'credit_days_applied' => 30,
            'customer_id' => $this->customer->id,
            'customer_name' => $this->customer->name,
            'grand_total' => 1000.00,
            'paid_amount' => 0.00,
            'payment_mode' => 'Credit',
            'payment_status' => 'unpaid',
            'status' => 'issued',
        ]);
    }

    private function headers(): array
    {
        return [
            'X-Store-Id' => (string) $this->store->id,
            'X-Counter-Id' => (string) $this->counter->id,
            'X-Idempotency-Key' => (string) Str::uuid(),
        ];
    }

    public function test_single_bill_override_allows_one_invoice_and_is_audited(): void
    {
        $badRole = $this->withHeaders($this->headers())->postJson('/api/till/credit-overrides', [
            'customer_id' => $this->customer->id,
            'pin' => '1111',
            'override_type' => 'single_bill',
            'document_external_id' => 'ext-1',
            'reason' => 'Promised tomorrow',
        ]);
        $badRole->assertStatus(403);

        $ok = $this->withHeaders($this->headers())->postJson('/api/till/credit-overrides', [
            'customer_id' => $this->customer->id,
            'pin' => '9999',
            'override_type' => 'single_bill',
            'document_external_id' => 'ext-1',
            'reason' => 'Doctor approved urgent supply',
        ]);
        $ok->assertStatus(201);
        $overrideId = $ok->json('override.id');

        $bill1 = $this->withHeaders($this->headers())->postJson('/api/invoices', [
            'external_id' => 'ext-1',
            'idempotency_key' => 'ext-1',
            'counter_code' => 'C01',
            'invoice_date' => now('Asia/Kolkata')->toDateString(),
            'customer_id' => $this->customer->id,
            'credit_override_id' => $overrideId,
            'payments' => [['mode' => 'Credit', 'amount' => 100.00]],
            'items' => [[
                'product_id' => $this->product->id,
                'batch_id' => $this->batch->id,
                'batch_no' => 'BCH-OVR-1',
                'qty' => 1,
                'units_per_pack' => 1,
                'unit_price' => 100.00,
                'gst_percent' => 0,
            ]],
        ]);
        $bill1->assertStatus(201);

        $bill2 = $this->withHeaders($this->headers())->postJson('/api/invoices', [
            'external_id' => 'ext-2',
            'idempotency_key' => 'ext-2',
            'counter_code' => 'C01',
            'invoice_date' => now('Asia/Kolkata')->toDateString(),
            'customer_id' => $this->customer->id,
            'payments' => [['mode' => 'Credit', 'amount' => 100.00]],
            'items' => [[
                'product_id' => $this->product->id,
                'batch_id' => $this->batch->id,
                'batch_no' => 'BCH-OVR-1',
                'qty' => 1,
                'units_per_pack' => 1,
                'unit_price' => 100.00,
                'gst_percent' => 0,
            ]],
        ]);
        $bill2->assertStatus(422)->assertJsonPath('code', 'CREDIT_PERIOD_BLOCKED');

        $this->assertDatabaseHas('credit_overrides', [
            'id' => $overrideId,
            'status' => 'consumed',
            'invoice_number' => $bill1->json('invoice.invoice_number'),
        ]);
        $this->assertTrue(AuditLog::where('store_id', $this->store->id)->where('action', 'credit_override_consumed')->exists());
    }

    public function test_until_date_override_allows_multiple_bills_until_expiry(): void
    {
        $validUntil = now('Asia/Kolkata')->addDays(5)->toDateString();

        $res = $this->withHeaders($this->headers())->postJson('/api/till/credit-overrides', [
            'customer_id' => $this->customer->id,
            'pin' => '9999',
            'override_type' => 'until_date',
            'valid_until' => $validUntil,
            'reason' => 'Promise to pay by Friday',
        ]);
        $res->assertStatus(201);

        $bill = $this->withHeaders($this->headers())->postJson('/api/invoices', [
            'external_id' => 'ext-ptp-1',
            'idempotency_key' => 'ext-ptp-1',
            'counter_code' => 'C01',
            'invoice_date' => now('Asia/Kolkata')->toDateString(),
            'customer_id' => $this->customer->id,
            'payments' => [['mode' => 'Credit', 'amount' => 100.00]],
            'items' => [[
                'product_id' => $this->product->id,
                'batch_id' => $this->batch->id,
                'batch_no' => 'BCH-OVR-1',
                'qty' => 1,
                'units_per_pack' => 1,
                'unit_price' => 100.00,
                'gst_percent' => 0,
            ]],
        ]);
        $bill->assertStatus(201);
    }
}
