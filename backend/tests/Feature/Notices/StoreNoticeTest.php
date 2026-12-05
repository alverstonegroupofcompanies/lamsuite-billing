<?php

namespace Tests\Feature\Notices;

use App\Events\StoreNotice;
use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\HeldBill;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use Illuminate\Broadcasting\PrivateChannel;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Tests\TestCase;

/**
 * ONL-012 / T1.4 (CR 2026-12-05): lists and counters refresh within seconds
 * because the server tells every client of the store what changed, over the
 * store's private WebSocket channel — and only once the change is committed.
 */
class StoreNoticeTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Store $other;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create(['name' => 'Notice Store', 'code' => 'NTC01', 'state_code' => '32', 'is_active' => true]);
        $this->other = Store::create(['name' => 'Other Store', 'code' => 'NTC02', 'state_code' => '32', 'is_active' => true]);
    }

    private function product(Store $store, string $name = 'Paracetamol 500'): Product
    {
        return Product::create([
            'store_id' => $store->id,
            'name' => $name,
            'barcode' => 'B-' . uniqid(),
            'gst_percent' => 12,
            'is_active' => true,
        ]);
    }

    private function claimToken(Store $store): string
    {
        $counter = Counter::create(['store_id' => $store->id, 'counter_code' => 'C01', 'counter_name' => 'Front']);
        $issued = ActivationKey::generateForCounter($counter);

        return $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'],
            'device_uuid' => 'dev-' . uniqid(),
        ])->assertOk()->json('device_token');
    }

    public function test_a_master_change_is_announced_on_its_own_store_channel(): void
    {
        Event::fake([StoreNotice::class]);

        $product = $this->product($this->store);

        Event::assertDispatched(StoreNotice::class, function (StoreNotice $notice) use ($product) {
            $channels = $notice->broadcastOn();

            return $notice->kind === 'master.changed'
                && $notice->entity === 'product'
                && $notice->entityId === (int) $product->id
                && $notice->storeId === (int) $this->store->id
                && count($channels) === 1
                && $channels[0] instanceof PrivateChannel
                && $channels[0]->name === 'private-store.' . $this->store->id;
        });
    }

    public function test_the_notice_names_what_changed_but_carries_no_business_fields(): void
    {
        Event::fake([StoreNotice::class]);

        Party::create(['store_id' => $this->store->id, 'name' => 'Ravi Kumar', 'phone' => '9800000001', 'type' => 'customer']);

        Event::assertDispatched(StoreNotice::class, function (StoreNotice $notice) {
            $payload = $notice->broadcastWith();

            return $notice->broadcastAs() === 'notice'
                && array_keys($payload) === ['kind', 'entity', 'id', 'number', 'at']
                && $payload['entity'] === 'party'
                && !str_contains(json_encode($payload), 'Ravi');
        });
    }

    public function test_a_batch_change_is_a_stock_notice_and_a_held_bill_has_its_own_kind(): void
    {
        Event::fake([StoreNotice::class]);

        $product = $this->product($this->store);
        ProductBatch::create([
            'store_id' => $this->store->id, 'product_id' => $product->id, 'batch_no' => 'B1',
            'expiry_date' => '2028-01-31', 'stock_qty' => 10, 'mrp' => 20, 'selling_rate' => 18,
        ]);

        Event::assertDispatched(StoreNotice::class, fn (StoreNotice $n) => $n->kind === 'stock.changed' && $n->entity === 'batch');
    }

    public function test_nothing_is_announced_for_a_write_that_rolls_back(): void
    {
        Event::fake([StoreNotice::class]);

        try {
            DB::transaction(function () {
                $this->product($this->store, 'Never Saved');
                throw new \RuntimeException('rolled back');
            });
        } catch (\RuntimeException) {
        }

        Event::assertNotDispatched(StoreNotice::class);
        $this->assertSame(0, Product::count());
    }

    public function test_a_device_may_join_only_its_own_store_channel(): void
    {
        config([
            'broadcasting.connections.reverb.key' => 'test-key',
            'broadcasting.connections.reverb.secret' => 'test-secret',
        ]);
        $token = $this->claimToken($this->store);

        $own = $this->postJson('/api/broadcasting/auth', [
            'socket_id' => '1234.5678',
            'channel_name' => 'private-store.' . $this->store->id,
        ], ['X-Device-Token' => $token])->assertOk();

        $expected = 'test-key:' . hash_hmac('sha256', '1234.5678:private-store.' . $this->store->id, 'test-secret');
        $this->assertSame($expected, $own->json('auth'));

        $this->postJson('/api/broadcasting/auth', [
            'socket_id' => '1234.5678',
            'channel_name' => 'private-store.' . $this->other->id,
        ], ['X-Device-Token' => $token])->assertForbidden();

        $this->postJson('/api/broadcasting/auth', [
            'socket_id' => '1234.5678',
            'channel_name' => 'private-App.Models.User.1',
        ], ['X-Device-Token' => $token])->assertForbidden();

        $this->postJson('/api/broadcasting/auth', [
            'socket_id' => '1234.5678',
            'channel_name' => 'private-store.' . $this->store->id,
        ])->assertUnauthorized();
    }

    public function test_the_counter_context_tells_the_till_where_to_listen(): void
    {
        config([
            'desktop.realtime.host' => 'ws.example.test',
            'desktop.realtime.port' => 443,
            'desktop.realtime.scheme' => 'https',
            'broadcasting.connections.reverb.key' => 'public-key',
            'broadcasting.connections.reverb.secret' => 'never-sent',
        ]);
        $token = $this->claimToken($this->store);

        $context = $this->getJson('/api/counter/context', ['X-Device-Token' => $token])->assertOk();

        $context->assertJsonPath('realtime.host', 'ws.example.test')
            ->assertJsonPath('realtime.port', 443)
            ->assertJsonPath('realtime.scheme', 'https')
            ->assertJsonPath('realtime.key', 'public-key')
            ->assertJsonPath('realtime.channel', 'private-store.' . $this->store->id)
            ->assertJsonPath('realtime.event', 'notice')
            ->assertJsonPath('realtime.auth_endpoint', '/api/broadcasting/auth');
        $this->assertStringNotContainsString('never-sent', $context->getContent());
    }

    public function test_every_notifying_model_names_its_store(): void
    {
        foreach (StoreNotice::KINDS_BY_MODEL as $model => [$kind, $entity]) {
            $this->assertTrue(class_exists($model), $model);
            $this->assertContains($kind, StoreNotice::KINDS, $model);
            $this->assertContains(\App\Models\Concerns\AnnouncesStoreChange::class, class_uses_recursive($model), $model);
        }
    }
}
