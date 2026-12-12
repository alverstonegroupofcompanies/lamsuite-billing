<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use App\Models\InterStoreDocument;
use App\Models\Party;
use App\Models\Store;
use App\Models\StoreTradingLink;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * IST-001/002/016 — linking creates the counterparty on each side, settings are
 * server-validated, unlink waits for pending documents, and a store outside the
 * pair sees nothing.
 */
class StoreTradingLinkTest extends TestCase
{
    use RefreshDatabase;

    private Store $seller;
    private Store $buyer;
    private Store $outsider;
    private User $superAdmin;

    protected function setUp(): void
    {
        parent::setUp();

        $this->seller = Store::create([
            'name' => 'Seller Pharmacy', 'code' => 'IST-A', 'state_code' => '32',
            'gstin' => '32AAAAA0000A1Z5', 'address' => '1 Seller Road', 'is_active' => true,
        ]);
        $this->buyer = Store::create([
            'name' => 'Buyer Pharmacy', 'code' => 'IST-B', 'state_code' => '29',
            'gstin' => '29BBBBB0000B1Z6', 'address' => '2 Buyer Road', 'is_active' => true,
        ]);
        $this->outsider = Store::create([
            'name' => 'Unrelated Store', 'code' => 'IST-C', 'state_code' => '32', 'is_active' => true,
        ]);

        $this->superAdmin = User::create([
            'name' => 'Super Admin', 'email' => 'super@ist.in',
            'password' => bcrypt('password123'), 'role' => 'super_admin', 'store_id' => null,
        ]);
    }

    private function admin(): static
    {
        return $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->seller->id]);
    }

    private function createLink(array $settings = []): StoreTradingLink
    {
        $this->admin()->postJson('/api/admin/trading/links', [
            'seller_store_id' => $this->seller->id,
            'buyer_store_id' => $this->buyer->id,
        ] + $settings)->assertCreated();

        return StoreTradingLink::orderByDesc('id')->firstOrFail();
    }

    public function test_link_creates_counterparties_with_gstin_address_state(): void
    {
        $link = $this->createLink();

        $customer = Party::where('store_id', $this->seller->id)->whereKey($link->seller_party_id)->firstOrFail();
        $this->assertSame('customer', $customer->type);
        $this->assertSame('Buyer Pharmacy', $customer->name);
        $this->assertSame('29BBBBB0000B1Z6', $customer->gstin);
        $this->assertSame('2 Buyer Road', $customer->address);
        $this->assertSame('29', $customer->state_code);

        $supplier = Party::where('store_id', $this->buyer->id)->whereKey($link->buyer_party_id)->firstOrFail();
        $this->assertSame('supplier', $supplier->type);
        $this->assertSame('Seller Pharmacy', $supplier->name);
        $this->assertSame('32AAAAA0000A1Z5', $supplier->gstin);
        $this->assertSame('32', $supplier->state_code);

        $this->assertTrue(AuditLog::where('action', 'trading_link_created')->exists());
    }

    public function test_duplicate_pair_and_self_link_are_refused(): void
    {
        $this->createLink();

        $this->admin()->postJson('/api/admin/trading/links', [
            'seller_store_id' => $this->seller->id,
            'buyer_store_id' => $this->buyer->id,
        ])->assertStatus(422);

        $this->admin()->postJson('/api/admin/trading/links', [
            'seller_store_id' => $this->seller->id,
            'buyer_store_id' => $this->seller->id,
        ])->assertStatus(422);
    }

    public function test_settings_defaults_and_validation(): void
    {
        $link = $this->createLink();
        $this->assertTrue($link->enabled);
        $this->assertFalse($link->auto_accept);
        $this->assertSame('seller_rate', $link->buyer_rate_rule);
        $this->assertSame(0, $link->mismatch_tolerance_paise);

        $this->admin()->putJson("/api/admin/trading/links/{$link->id}", [
            'auto_accept' => true,
            'buyer_rate_rule' => 'buyer_mrp',
            'mismatch_tolerance_paise' => 50,
        ])->assertOk();

        $link->refresh();
        $this->assertTrue($link->auto_accept);
        $this->assertSame('buyer_mrp', $link->buyer_rate_rule);
        $this->assertSame(50, $link->mismatch_tolerance_paise);

        $this->admin()->putJson("/api/admin/trading/links/{$link->id}", [
            'buyer_rate_rule' => 'whatever',
        ])->assertStatus(422);
    }

    public function test_party_identity_refreshes_when_the_other_store_changes(): void
    {
        $link = $this->createLink();

        $this->buyer->update(['gstin' => '29BBBBB0000B2Z7', 'address' => '9 New Road']);
        $this->admin()->putJson("/api/admin/trading/links/{$link->id}", ['enabled' => true])->assertOk();

        $customer = Party::find($link->seller_party_id);
        $this->assertSame('29BBBBB0000B2Z7', $customer->gstin);
        $this->assertSame('9 New Road', $customer->address);
    }

    public function test_unlink_blocked_while_documents_pending_then_allowed(): void
    {
        $link = $this->createLink();
        $doc = InterStoreDocument::create([
            'link_id' => $link->id, 'kind' => 'invoice', 'status' => 'sent',
            'seller_invoice_number' => 'INV-1', 'seller_grand_total' => 100,
        ]);

        $this->admin()->deleteJson("/api/admin/trading/links/{$link->id}")->assertStatus(422);

        $doc->update(['status' => 'posted']);
        $this->admin()->deleteJson("/api/admin/trading/links/{$link->id}")->assertOk();

        $link->refresh();
        $this->assertSame('unlinked', $link->status);
        $this->assertFalse(Party::find($link->seller_party_id)->is_active);
        $this->assertFalse(Party::find($link->buyer_party_id)->is_active);
    }

    public function test_till_links_are_role_scoped_and_isolated(): void
    {
        $link = $this->createLink();

        $sellerView = $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->seller->id])
            ->getJson('/api/inter-store/links')->assertOk()->json('links');
        $this->assertCount(1, $sellerView);
        $this->assertSame('seller', $sellerView[0]['role']);
        $this->assertSame($link->seller_party_id, $sellerView[0]['party_id']);
        $this->assertSame('Buyer Pharmacy', $sellerView[0]['counterpart']['name']);

        $buyerView = $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->buyer->id])
            ->getJson('/api/inter-store/links')->assertOk()->json('links');
        $this->assertSame('buyer', $buyerView[0]['role']);
        $this->assertSame($link->buyer_party_id, $buyerView[0]['party_id']);

        $outsiderView = $this->actingAs($this->superAdmin, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->outsider->id])
            ->getJson('/api/inter-store/links')->assertOk()->json('links');
        $this->assertSame([], $outsiderView);
    }

    public function test_outsider_owner_cannot_read_or_write_the_pair(): void
    {
        $link = $this->createLink();

        $owner = User::create([
            'name' => 'Outsider Owner', 'email' => 'owner@ist-c.in',
            'password' => bcrypt('password123'), 'role' => 'store_owner', 'store_id' => $this->outsider->id,
        ]);

        $this->actingAs($owner, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->outsider->id])
            ->getJson("/api/admin/trading/links/{$link->id}")->assertStatus(404);

        $this->actingAs($owner, 'sanctum')
            ->withHeaders(['X-Store-Id' => (string) $this->outsider->id])
            ->postJson('/api/admin/trading/links', [
                'seller_store_id' => $this->seller->id,
                'buyer_store_id' => $this->buyer->id,
            ])->assertStatus(403);
    }
}