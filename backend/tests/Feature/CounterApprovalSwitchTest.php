<?php

namespace Tests\Feature;

use App\Models\Counter;
use App\Models\Invoice;
use App\Models\InvoiceApproval;
use App\Models\InvoiceItem;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * The owner may switch manager approval for editing or cancelling off, per counter.
 * A counter that never had the switch touched still asks.
 */
class CounterApprovalSwitchTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private User $manager;
    private User $cashier;
    private Product $product;
    private ProductBatch $batch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Cancel Approval Pharmacy',
            'code' => 'CAP-01',
            'is_active' => true,
        ]);

        User::create([
            'name' => 'Store Owner',
            'email' => 'owner@cap.in',
            'password' => bcrypt('owner-secret'),
            'role' => 'store_owner',
            'store_id' => $this->store->id,
        ]);

        $this->manager = User::create([
            'name' => 'Floor Manager',
            'email' => 'manager@cap.in',
            'username' => 'manager1',
            'password' => bcrypt('manager-pass'),
            'pin_hash' => bcrypt('246810'),
            'role' => 'manager',
            'store_id' => $this->store->id,
        ]);

        $this->cashier = User::create([
            'name' => 'Counter Cashier',
            'email' => 'cashier@cap.in',
            'password' => bcrypt('cashier-pass'),
            'role' => 'cashier',
            'store_id' => $this->store->id,
        ]);

        Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Counter 01',
            'status' => 'active',
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Cancellable Tablet',
            'current_stock' => 100,
            'mrp' => 10.00,
            'sel_rate' => 10.00,
            'gst_percent' => 0,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'CAP-B1',
            'expiry_date' => '2028-12-31',
            'stock_qty' => 100,
            'mrp' => 10.00,
            'selling_rate' => 10.00,
        ]);
    }

    private function makeInvoice(string $number = 'CAP-INV-100'): Invoice
    {
        $invoice = Invoice::create([
            'store_id' => $this->store->id,
            'invoice_number' => $number,
            'invoice_date' => now()->toDateString(),
            'grand_total' => 100,
            'tax_total' => 0,
            'status' => 'issued',
            'payment_mode' => 'Cash',
        ]);

        InvoiceItem::create([
            'invoice_id' => $invoice->id,
            'product_id' => $this->product->id,
            'product_name' => $this->product->name,
            'batch_no' => 'CAP-B1',
            'qty' => 10,
            'units_per_pack' => 1,
            'unit_price' => 10,
            'total_amount' => 100,
        ]);

        return $invoice->fresh('items');
    }

    private function managerGrantPayload(array $overrides = []): array
    {
        return array_merge([
            'action' => 'cancel',
            'mode' => 'manager',
            'identifier' => 'manager1',
            'secret' => 'manager-pass',
            'requested_by' => 'Counter Cashier',
            'requested_by_user_id' => $this->cashier->id,
            'counter_code' => 'C01',
        ], $overrides);
    }

    private function setRules(array $rules): void
    {
        Counter::where('store_id', $this->store->id)->firstOrFail()->update(['permission_profile' => $rules]);
    }

    public function test_a_counter_with_cancel_approval_off_cancels_without_a_grant(): void
    {
        $this->setRules(['cancellations' => ['till_approval' => false]]);
        $invoice = $this->makeInvoice();

        $this->postJson("/api/invoices/{$invoice->id}/cancel", [
            'reason' => 'Billing mistake',
            'operator' => 'Counter Cashier',
        ])->assertOk()->assertJson(['success' => true, 'status' => 'cancelled']);

        $this->assertEquals(110.0, (float) $this->batch->fresh()->stock_qty);
        $this->assertDatabaseHas('audit_logs', ['action' => 'invoice_cancelled', 'entity_id' => (string) $invoice->id]);
    }

    public function test_switching_edit_approval_off_leaves_cancel_approval_on(): void
    {
        $this->setRules(['edits' => ['till_approval' => false]]);
        $invoice = $this->makeInvoice();

        $this->postJson("/api/invoices/{$invoice->id}/cancel", ['reason' => 'Billing mistake'])
            ->assertStatus(403)
            ->assertJson(['code' => 'CANCEL_APPROVAL_REQUIRED']);
    }

    public function test_a_demanded_approval_wins_over_the_switch(): void
    {
        $this->setRules(['cancellations' => ['till_approval' => false, 'approval_required' => true]]);
        $invoice = $this->makeInvoice();

        $this->postJson("/api/invoices/{$invoice->id}/cancel", ['reason' => 'Billing mistake'])
            ->assertStatus(403);
    }

    public function test_the_edit_dialog_grant_satisfies_a_counter_that_demands_approval(): void
    {
        $this->setRules(['edits' => ['approval_required' => true]]);
        $invoice = $this->makeInvoice();
        $token = $this->grantCancellationToken($invoice, $this->managerGrantPayload(['action' => 'edit']));

        $body = [
            'payment_mode' => 'Cash',
            'approval_token' => $token,
            'items' => [[
                'product_id' => $this->product->id,
                'product_name' => $this->product->name,
                'batch_id' => $this->batch->id,
                'batch_no' => 'CAP-B1',
                'qty' => 5,
                'units_per_pack' => 1,
                'unit_price' => 10,
                'total_amount' => 50,
            ]],
        ];

        $this->putJson("/api/invoices/{$invoice->id}", $body)->assertOk();
        $this->assertNotNull(InvoiceApproval::firstOrFail()->consumed_at);
    }
}
