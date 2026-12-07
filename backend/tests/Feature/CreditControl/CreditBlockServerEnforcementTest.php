<?php

namespace Tests\Feature\CreditControl;

use App\Models\Counter;
use App\Models\CreditControlSetting;
use App\Models\Invoice;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class CreditBlockServerEnforcementTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Counter $counter;
    private Party $customer;
    private Product $product;
    private ProductBatch $batch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Billing Store',
            'code' => 'BILL1',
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
            'device_uuid' => 'uuid_credit_c01',
        ]);

        CreditControlSetting::create(array_merge(CreditControlSetting::defaultAttributes(), [
            'store_id' => $this->store->id,
            'credit_control_enabled' => true,
            'default_credit_days' => 30,
            'default_grace_days' => 15,
            'block_after_grace' => true,
            'block_scope' => 'credit_sales_only',
            'min_overdue_amount' => 0,
        ]));

        $this->customer = Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'Blocked Clinic',
            'phone' => '9998887770',
            'credit_limit' => 50000,
            'current_balance' => 1000,
            'is_active' => true,
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Paracetamol 500',
            'sku' => 'PARA500',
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
            'batch_no' => 'BCH-CRD-1',
            'expiry_date' => '2028-12-31',
            'stock_qty' => 100,
            'mrp' => 100,
            'selling_rate' => 100,
        ]);

        Invoice::create([
            'store_id' => $this->store->id,
            'module_key' => 'invoice',
            'invoice_number' => 'INV-OLD-1',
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

    private function tillHeaders(): array
    {
        return [
            'X-Store-Id' => (string) $this->store->id,
            'X-Counter-Id' => (string) $this->counter->id,
            'X-Idempotency-Key' => (string) Str::uuid(),
        ];
    }

    private function billPayload(string $paymentMode = 'Credit', float $paidAmount = 0.0): array
    {
        $ext = (string) Str::uuid();
        return [
            'external_id' => $ext,
            'idempotency_key' => $ext,
            'counter_code' => 'C01',
            'invoice_date' => now('Asia/Kolkata')->toDateString(),
            'customer_id' => $this->customer->id,
            'payment_mode' => $paymentMode,
            'paid_amount' => $paidAmount,
            'payments' => $paymentMode === 'Credit'
                ? [['mode' => 'Credit', 'amount' => 100.00]]
                : [['mode' => 'Cash', 'amount' => 100.00]],
            'items' => [[
                'product_id' => $this->product->id,
                'batch_id' => $this->batch->id,
                'batch_no' => 'BCH-CRD-1',
                'qty' => 1,
                'units_per_pack' => 1,
                'unit_price' => 100.00,
                'gst_percent' => 0,
            ]],
        ];
    }

    public function test_till_customer_credit_status_endpoint_returns_overdue_details(): void
    {
        $res = $this->withHeaders($this->tillHeaders())
            ->getJson("/api/till/customers/{$this->customer->id}/credit-status");

        $res->assertOk()
            ->assertJsonPath('status', 'blocked')
            ->assertJsonPath('overdue_amount', 1000)
            ->assertJsonCount(1, 'overdue_invoices');
    }

    public function test_server_blocks_credit_invoice_at_commit_with_specific_error_code(): void
    {
        $res = $this->withHeaders($this->tillHeaders())
            ->postJson('/api/invoices', $this->billPayload('Credit', 0.0));

        $res->assertStatus(422)
            ->assertJsonPath('code', 'CREDIT_PERIOD_BLOCKED');

        $msg = (string) ($res->json('message') ?? $res->json('error') ?? '');
        $this->assertStringContainsString('Credit blocked:', $msg);
        $this->assertStringContainsString('overdue since', $msg);
        $this->assertStringContainsString('grace ended', $msg);
    }

    public function test_cash_only_allowed_when_scope_is_credit_sales_only_and_blocked_when_all_sales(): void
    {
        $cashRes = $this->withHeaders($this->tillHeaders())
            ->postJson('/api/invoices', $this->billPayload('Cash', 100.0));

        $cashRes->assertStatus(201);
        $this->assertSame(30, $cashRes->json('invoice.credit_days_applied'));

        CreditControlSetting::where('store_id', $this->store->id)->update(['block_scope' => 'all_sales']);

        $allSalesRes = $this->withHeaders($this->tillHeaders())
            ->postJson('/api/invoices', $this->billPayload('Cash', 100.0));

        $allSalesRes->assertStatus(422)
            ->assertJsonPath('code', 'CREDIT_PERIOD_BLOCKED');
    }
}
