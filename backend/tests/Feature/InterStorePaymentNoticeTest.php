<?php

namespace Tests\Feature;

use App\Models\CustomerPayment;
use App\Models\SupplierPayment;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\BuildsInterStorePair;
use Tests\TestCase;

/** IST-015/021 — a payment on one side asks the other to confirm; nothing is created there. */
class InterStorePaymentNoticeTest extends TestCase
{
    use BuildsInterStorePair;
    use RefreshDatabase;

    public function test_buyer_payment_to_the_seller_store_asks_the_seller_to_confirm_and_creates_nothing_there(): void
    {
        $this->buildPair('PAY');
        $link = $this->linkPair();

        $this->as($this->buyer)->postJson('/api/payments/supplier', [
            'supplier_id' => $link->buyer_party_id,
            'amount' => 100,
            'payment_mode' => 'Bank',
            'reference_no' => 'UTR-1',
        ])->assertCreated();

        $this->assertSame(1, SupplierPayment::where('store_id', $this->buyer->id)->count());
        $this->assertSame(0, CustomerPayment::where('store_id', $this->seller->id)->count());
        $this->assertDatabaseHas('notifications', ['store_id' => $this->seller->id, 'type' => 'inter_store_payment_confirm']);
        $this->assertDatabaseMissing('notifications', ['store_id' => $this->buyer->id, 'type' => 'inter_store_payment_confirm']);
        $this->assertDatabaseHas('audit_logs', ['action' => 'ist_payment_notice']);
    }

    public function test_seller_receipt_asks_the_buyer_to_confirm_and_a_prefs_off_pair_sends_no_notice(): void
    {
        $this->buildPair('PAY2');
        $link = $this->linkPair();

        $this->as($this->seller)->postJson('/api/payments/customer', [
            'customer_id' => $link->seller_party_id,
            'amount' => 50,
            'payment_mode' => 'Cash',
        ])->assertCreated();
        $this->assertDatabaseHas('notifications', ['store_id' => $this->buyer->id, 'type' => 'inter_store_payment_confirm']);
        $this->assertSame(0, SupplierPayment::where('store_id', $this->buyer->id)->count());

        $link->update(['notify_on_post' => false]);
        \App\Models\Notification::query()->delete();
        $this->as($this->seller)->postJson('/api/payments/customer', [
            'customer_id' => $link->seller_party_id,
            'amount' => 10,
            'payment_mode' => 'Cash',
        ])->assertCreated();
        $this->assertSame(0, \App\Models\Notification::count());
        // The audit row is written whatever the notification preference says.
        $this->assertSame(2, \App\Models\AuditLog::where('action', 'ist_payment_notice')->count());
    }

    public function test_a_payment_to_an_ordinary_party_sends_no_notice(): void
    {
        $this->buildPair('PAY3');
        $this->linkPair();
        $plain = \App\Models\Party::create(['store_id' => $this->buyer->id, 'name' => 'Local Supplier', 'type' => 'supplier']);

        $this->as($this->buyer)->postJson('/api/payments/supplier', [
            'supplier_id' => $plain->id,
            'amount' => 10,
            'payment_mode' => 'Cash',
        ])->assertCreated();
        $this->assertSame(0, \App\Models\Notification::where('type', 'inter_store_payment_confirm')->count());
    }
}
