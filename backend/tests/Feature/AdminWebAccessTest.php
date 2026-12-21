<?php

namespace Tests\Feature;

use App\Models\AdminWebSession;
use App\Models\Counter;
use App\Models\Device;
use App\Models\Invoice;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/** An admin access key opens the web POS on one store without creating a counter. */
class AdminWebAccessTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Store $other;
    private User $owner;
    private Product $product;
    private ProductBatch $batch;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create(['name' => 'Store A', 'code' => 'SA', 'state_code' => '32', 'is_active' => true, 'gst_type' => 'regular', 'tax_mode' => 'exclusive']);
        $this->other = Store::create(['name' => 'Store B', 'code' => 'SB', 'state_code' => '32', 'is_active' => true]);
        $this->owner = User::create(['name' => 'Owner', 'email' => 'owner@test.in', 'password' => bcrypt('password123'), 'role' => 'super_admin', 'store_id' => $this->store->id]);
        $this->product = Product::create(['store_id' => $this->store->id, 'name' => 'Syrup', 'current_stock' => 100, 'mrp' => 90, 'sel_rate' => 90, 'gst_percent' => 0, 'units_per_pack' => 1, 'is_active' => true]);
        $this->batch = ProductBatch::create(['store_id' => $this->store->id, 'product_id' => $this->product->id, 'batch_no' => 'B1', 'expiry_date' => '2028-12-31', 'stock_qty' => 100, 'mrp' => 90, 'selling_rate' => 90]);
    }

    private function asOwner(): static
    {
        return $this->actingAs($this->owner, 'sanctum')->withHeaders(['X-Store-Id' => (string) $this->store->id]);
    }

    private function key(): string
    {
        $code = $this->asOwner()->postJson('/api/admin/web-access/keys')->assertOk()->json('code');
        $this->app['auth']->forgetGuards();
        $this->flushHeaders();

        return $code;
    }

    private function signIn(): string
    {
        return $this->postJson('/api/counters/claim', ['code' => $this->key(), 'device_uuid' => 'browser-1'])
            ->assertOk()->json('device_token');
    }

    private function till(string $token, ?string $key = null): static
    {
        $this->flushHeaders();

        return $this->withHeaders(array_filter(['X-Device-Token' => $token, 'X-Idempotency-Key' => $key]));
    }

    private function sale(string $id): array
    {
        return [
            'external_id' => $id,
            'counter_id' => 'cntr_0',
            'customer_name' => 'Walk-in Customer',
            'payment_mode' => 'Cash',
            'payments' => [['mode' => 'Cash', 'amount' => 90]],
            'items' => [['product_name' => 'Syrup', 'product_id' => $this->product->id, 'batch_id' => $this->batch->id, 'batch_no' => 'B1', 'qty' => 1, 'units_per_pack' => 1, 'unit_price' => 90, 'gst_percent' => 0]],
        ];
    }

    public function test_signing_in_creates_no_counter_and_no_device(): void
    {
        $key = $this->key();
        $body = $this->postJson('/api/counters/claim', ['code' => $key, 'device_uuid' => 'browser-1'])
            ->assertOk()->assertJsonPath('admin_access', true)->assertJsonPath('counter.counter_code', 'ADMIN')->json();

        $this->assertSame(0, Counter::count());
        $this->assertSame(0, Device::count());
        $this->assertSame(1, AdminWebSession::count());

        // One key, one browser.
        $this->postJson('/api/counters/claim', ['code' => $key, 'device_uuid' => 'browser-2'])->assertStatus(401);

        $token = $body['device_token'];
        $this->till($token)->getJson('/api/counter/context')->assertOk()->assertJsonPath('admin_access', true);
        $this->till($token)->getJson('/api/counter/profile-version')->assertOk();
        $this->till($token)->getJson('/api/numbering/series')->assertOk();
        $this->till($token)->getJson('/api/products')->assertOk();
        $this->till($token)->postJson('/api/device-sessions/heartbeat', ['device_uuid' => 'browser-1'])->assertOk();
        $this->assertDatabaseCount('device_sessions', 0);
        $this->till($token)->postJson('/api/devices/validate')->assertOk()->assertJsonPath('valid', true);
    }

    public function test_an_admin_bill_is_filed_edited_and_cancelled_without_a_counter(): void
    {
        $token = $this->signIn();

        $id = $this->till($token, 'bill-1')->postJson('/api/invoices', $this->sale('bill-1'))
            ->assertStatus(201)->json('invoice.id');
        $invoice = Invoice::findOrFail($id);
        $this->assertNull($invoice->counter_id);
        $this->assertSame('ADMIN', $invoice->counter_code);
        $this->assertSame(99.0, (float) $this->batch->fresh()->stock_qty);

        $this->till($token)->getJson('/api/invoices')->assertOk();
        $this->till($token, 'edit-1')->putJson("/api/invoices/{$id}", ['items' => $this->sale('bill-1')['items'], 'notes' => 'revised', 'reason' => 'fix'])->assertOk();
        $this->assertNull($invoice->fresh()->counter_id);
        $this->assertSame('ADMIN', $invoice->fresh()->counter_code);

        // Cancelling still takes an approver, as it does at any counter.
        $grant = $this->till($token)->postJson("/api/invoices/{$id}/approvals/verify", [
            'action' => 'cancel', 'mode' => 'manager', 'identifier' => 'owner@test.in', 'secret' => 'password123',
        ])->assertOk()->json('token');
        $this->till($token, 'cancel-1')->postJson("/api/invoices/{$id}/cancel", ['reason' => 'test', 'approval_token' => $grant])->assertOk();
        $this->assertSame(100.0, (float) $this->batch->fresh()->stock_qty);
    }

    public function test_an_admin_edit_of_a_counters_bill_leaves_it_on_that_counter(): void
    {
        $counter = Counter::create(['store_id' => $this->store->id, 'counter_code' => 'C01', 'counter_name' => 'Main']);
        $token = $this->signIn();
        $id = $this->till($token, 'bill-2')->postJson('/api/invoices', $this->sale('bill-2'))->assertStatus(201)->json('invoice.id');
        Invoice::whereKey($id)->update(['counter_id' => $counter->id, 'counter_code' => 'C01']);

        $this->till($token, 'edit-2')->putJson("/api/invoices/{$id}", ['items' => $this->sale('bill-2')['items'], 'notes' => 'revised'])->assertOk();

        $this->assertSame($counter->id, (int) Invoice::findOrFail($id)->counter_id);
    }

    public function test_held_bills_drafts_and_returns_work(): void
    {
        $token = $this->signIn();

        $held = $this->till($token, 'hold-1')->postJson('/api/held-bills', ['items_count' => 1, 'grand_total' => 90, 'cart_payload' => ['a' => 1]])
            ->assertStatus(201)->assertJsonPath('held_bill.held_by_counter_id', 'ADMIN')->json('held_bill.id');
        $this->till($token, 'claim-1')->postJson("/api/held-bills/{$held}/claim")->assertOk();

        $this->till($token, 'draft-1')->putJson('/api/drafts/cart-1', ['cart_payload' => ['items' => []], 'version' => 1])->assertSuccessful();

        $number = $this->till($token, 'bill-3')->postJson('/api/invoices', $this->sale('bill-3'))->assertStatus(201)->json('invoice.invoice_number');
        $this->till($token, 'ret-1')->postJson('/api/returns/sales', [
            'external_id' => 'ret-1', 'original_invoice_number' => $number, 'refund_mode' => 'Cash',
            'items' => [['product_id' => $this->product->id, 'batch_no' => 'B1', 'qty' => 1, 'rate' => 90]],
        ])->assertSuccessful();
    }

    public function test_counter_only_actions_are_refused(): void
    {
        $token = $this->signIn();

        foreach ([
            ['getJson', '/api/counter/shift'],
            ['postJson', '/api/counter/shift/open'],
            ['postJson', '/api/counter/unlock'],
            ['postJson', '/api/sync/push/parties'],
            ['postJson', '/api/expenses'],
        ] as [$method, $uri]) {
            $this->till($token, 'x-1')->{$method}($uri)->assertStatus(403)->assertJsonPath('code', 'counter_required');
        }
    }

    public function test_the_session_is_held_to_its_store_and_has_no_panel_access(): void
    {
        $token = $this->signIn();

        $this->till($token)->getJson('/api/products?store_id=' . $this->other->id)->assertStatus(403);
        $this->till($token)->getJson('/api/admin/web-access')->assertStatus(401);
        $this->flushHeaders();
        $this->withToken($token)->getJson('/api/admin/counters')->assertStatus(401);
    }

    public function test_revoking_or_expiry_ends_the_session(): void
    {
        $token = $this->signIn();
        $session = AdminWebSession::firstOrFail();

        $this->flushHeaders();
        $this->asOwner()->getJson('/api/admin/web-access')->assertOk()->assertJsonCount(1, 'sessions')->assertJsonMissingPath('sessions.0.token_hash');
        $this->asOwner()->postJson("/api/admin/web-access/sessions/{$session->id}/revoke")->assertOk();
        $this->app['auth']->forgetGuards();

        $this->till($token)->getJson('/api/products')->assertStatus(401);

        $session->update(['revoked_at' => null, 'expires_at' => now()->subMinute()]);
        $this->till($token)->getJson('/api/products')->assertStatus(401);
    }

    public function test_a_revoked_or_expired_key_opens_nothing(): void
    {
        $key = $this->key();
        $this->travel(25)->hours();
        $this->postJson('/api/counters/claim', ['code' => $key, 'device_uuid' => 'browser-1'])->assertStatus(401);
        $this->assertSame(0, AdminWebSession::count());
    }
}
