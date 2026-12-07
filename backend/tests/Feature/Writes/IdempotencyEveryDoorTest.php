<?php

namespace Tests\Feature\Sync;

use App\Models\Counter;
use App\Models\Invoice;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;

/**
 * T2.1 / ONL-001: no live door files a document without a command id, and the
 * scan keeps a future door from forgetting the middleware.
 */
class IdempotencyEveryDoorTest extends TestCase
{
    use RefreshDatabase;

    /** Every route that creates or changes business data from the till. */
    private const DOORS = [
        ['POST', 'api/invoices'],
        ['POST', 'api/invoices/{id}/cancel'],
        ['POST', 'api/expenses'],
        ['POST', 'api/products'],
        ['PUT', 'api/products/{id}'],
        ['DELETE', 'api/products/{id}'],
        ['POST', 'api/products/{id}/batches'],
        ['POST', 'api/customers'],
        ['PUT', 'api/customers/{id}'],
        ['POST', 'api/purchases'],
        ['POST', 'api/sales-orders'],
        ['POST', 'api/stock/adjustments'],
        ['POST', 'api/stock/transfers'],
        ['POST', 'api/stock/transfers/{id}/receive'],
        ['POST', 'api/stock/transfers/{id}/cancel'],
        ['POST', 'api/payments/customer'],
        ['POST', 'api/payments/supplier'],
        ['POST', 'api/returns/sales'],
        ['POST', 'api/returns/purchase'],
    ];

    private Store $store;
    private Product $product;
    private ProductBatch $batch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Every Door Store',
            'code' => 'EDOOR',
            'tax_mode' => 'exclusive',
            'gst_type' => 'regular',
            'state_code' => '32',
            'is_active' => true,
        ]);

        Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Billing Counter 01',
            'status' => 'active',
            'device_uuid' => 'uuid_edoor_c01',
        ]);

        $this->product = Product::create([
            'store_id' => $this->store->id,
            'name' => 'Every Door Tablet',
            'barcode' => '890000000901',
            'current_stock' => 50,
            'mrp' => 120.00,
            'sel_rate' => 100.00,
            'gst_percent' => 12.00,
            'units_per_pack' => 1,
            'is_active' => true,
        ]);

        $this->batch = ProductBatch::create([
            'store_id' => $this->store->id,
            'product_id' => $this->product->id,
            'batch_no' => 'ED-1',
            'expiry_date' => '2027-12-31',
            'stock_qty' => 50,
            'mrp' => 120.00,
            'selling_rate' => 100.00,
        ]);
    }

    public function test_every_live_door_carries_the_command_id_middleware(): void
    {
        $router = app('router');
        $missing = [];

        foreach (self::DOORS as [$method, $uri]) {
            $route = collect($router->getRoutes())->first(
                fn ($route) => strtolower((string) $uri) === strtolower($route->uri())
                    && in_array($method, $route->methods(), true)
            );

            if ($route === null) {
                $missing[] = "{$method} /{$uri} (not registered)";
                continue;
            }

            if (!in_array('idempotency', $route->gatherMiddleware(), true)) {
                $missing[] = "{$method} /{$uri}";
            }
        }

        $this->assertSame([], $missing, 'Live doors without RequireIdempotencyKey: ' . implode(', ', $missing));
    }

    public function test_a_bill_without_a_command_id_is_refused_before_it_is_filed(): void
    {
        $this->autoIdempotencyKey = false;

        $res = $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/invoices', $this->cart());

        $res->assertStatus(422)
            ->assertJsonPath('code', 'IDEMPOTENCY_KEY_REQUIRED');

        $this->assertSame(0, Invoice::count());
    }

    public function test_a_master_write_without_a_command_id_is_refused(): void
    {
        $this->autoIdempotencyKey = false;

        $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/products', ['name' => 'No Key Product', 'mrp' => 10])
            ->assertStatus(422)
            ->assertJsonPath('code', 'IDEMPOTENCY_KEY_REQUIRED');

        $this->assertSame(0, Product::where('name', 'No Key Product')->count());
    }

    public function test_the_header_key_lets_the_bill_through(): void
    {
        $res = $this->withHeader('X-Store-Id', $this->store->id)
            ->withHeader('X-Idempotency-Key', '0190c0de-0000-7000-8000-000000000001')
            ->postJson('/api/invoices', $this->cart());

        $res->assertStatus(201);
        $this->assertSame(1, Invoice::count());
    }

    public function test_a_legacy_body_key_is_accepted_as_the_same_command_id(): void
    {
        $this->autoIdempotencyKey = false;

        $res = $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/invoices', $this->cart() + ['idempotency_key' => 'legacy-bill-0001']);

        $res->assertStatus(201);
        $this->assertSame(1, Invoice::count());
    }

    public function test_a_key_with_forbidden_characters_is_refused(): void
    {
        $this->autoIdempotencyKey = false;

        $this->withHeader('X-Store-Id', $this->store->id)
            ->withHeader('X-Idempotency-Key', 'bad key/with spaces')
            ->postJson('/api/invoices', $this->cart())
            ->assertStatus(422)
            ->assertJsonPath('code', 'IDEMPOTENCY_KEY_INVALID');

        $this->assertSame(0, Invoice::count());
    }

    private function cart(): array
    {
        return [
            'counter_code' => 'C01',
            'customer_name' => 'Walk-in Customer',
            'payment_mode' => 'Cash',
            'items' => [[
                'product_id' => $this->product->id,
                'batch_id' => $this->batch->id,
                'qty' => 1,
                'units_per_pack' => 1,
                'unit_price' => 100.00,
                'gst_percent' => 12.00,
            ]],
        ];
    }
}
