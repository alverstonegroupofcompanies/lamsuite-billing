<?php

namespace Tests\Feature;

use App\Models\ActivationKey;
use App\Models\CompanySetting;
use App\Models\Counter;
use App\Models\CounterSequence;
use App\Models\Invoice;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * TALLY-01 — how a serial is rendered.
 *
 * A store sets the numbering for each series (a suffix, a minimum digit width, zero fill), a counter
 * may override it for one of its own series, and the server resolves the rule and ships it with the
 * series so the till prints the number the store's book holds. A width is a floor, never a ceiling:
 * a serial that outgrew it keeps every digit, because shortening it would re-issue a number.
 */
class CounterNumberingTest extends TestCase
{
    use RefreshDatabase;

    /** @var array<string,string> */
    private array $tokens = [];

    private function store(string $code): Store
    {
        return Store::create([
            'name' => "LamStone {$code}",
            'code' => $code,
            'state_code' => '32',
            'tax_mode' => 'inclusive',
            'gst_type' => 'regular',
            'is_active' => true,
        ]);
    }

    private function financialYearOf(Store $store): string
    {
        return app(\App\Services\DocumentNumbering\FinancialYearResolver::class)
            ->resolve((int) $store->id, now()->toDateString());
    }

    /** @return array{counter:Counter, token:string} */
    private function claim(Store $store, string $counterCode): array
    {
        $counter = Counter::create([
            'store_id' => $store->id,
            'counter_code' => $counterCode,
            'counter_name' => "{$counterCode} Counter",
            'location_name' => 'Shop floor',
        ]);

        $claim = $this->postJson('/api/counters/claim', [
            'code' => ActivationKey::generateForCounter($counter)['raw_key'],
            'device_uuid' => "dev-{$store->id}-{$counterCode}",
        ])->assertOk()->json();

        $this->tokens["{$store->id}:{$counterCode}"] = $claim['device_token'];

        return ['counter' => $counter->fresh(), 'token' => $claim['device_token']];
    }

    private function owner(Store $store): User
    {
        return User::create([
            'store_id' => $store->id,
            'name' => 'Store Owner',
            'email' => "owner-{$store->code}@lamstone.in",
            'password' => bcrypt('password123'),
            'role' => 'store_owner',
            'is_active' => true,
        ]);
    }

    /** The store's numbering defaults, written the way the admin panel writes them. */
    private function numberStore(Store $store, array $numbering): void
    {
        CompanySetting::updateOrCreate(
            ['store_id' => $store->id, 'key' => 'sequences'],
            ['value' => [
                'invoicePrefix' => 'INV',
                'nextInvoiceNumber' => 1001,
                'returnPrefix' => 'SR',
                'nextReturnNumber' => 1,
                'numbering' => $numbering,
            ]]
        );
    }

    private function product(Store $store): array
    {
        $product = Product::create([
            'store_id' => $store->id,
            'name' => 'Paracetamol 650mg',
            'mrp' => 30.00,
            'sel_rate' => 25.00,
            'gst_percent' => 12.00,
            'units_per_pack' => 1,
            'current_stock' => 100,
            'hsn_sac_code' => '30049090',
            'is_active' => true,
        ]);

        $batch = ProductBatch::create([
            'store_id' => $store->id,
            'product_id' => $product->id,
            'batch_no' => 'BATCH-A',
            'expiry_date' => '2028-01-01',
            'stock_qty' => 100,
            'mrp' => 30.00,
            'purchase_rate' => 18.00,
            'selling_rate' => 25.00,
        ]);

        return ['product' => $product, 'batch' => $batch];
    }

    /** @return \Illuminate\Testing\TestResponse */
    private function bill(Store $store, array $fixture, string $counterCode, array $overrides = [])
    {
        return $this->withHeaders(['X-Device-Token' => $this->tokens["{$store->id}:{$counterCode}"]])
            ->postJson('/api/invoices', array_merge([
                'counter_code' => $counterCode,
                'customer_name' => 'Walk-in Customer',
                'payment_mode' => 'Cash',
                'items' => [[
                    'product_id' => $fixture['product']->id,
                    'batch_id' => $fixture['batch']->id,
                    'batch_no' => 'BATCH-A',
                    'qty' => 1,
                    'unit_price' => 25.00,
                    'gst_percent' => 12.00,
                ]],
            ], $overrides));
    }

    /** @return array<string,array> doc_type => item */
    private function manifestOf(string $token): array
    {
        $items = $this->getJson('/api/counter/sequences', ['X-Device-Token' => $token])
            ->assertOk()
            ->json('items');

        return array_column($items, null, 'doc_type');
    }

    public function test_the_number_the_till_shows_is_replaced_by_the_stores_next_number(): void
    {
        $store = $this->store('NUMB06');
        $claimed = $this->claim($store, 'C01');
        $fixture = $this->product($store);
        $fy = $this->financialYearOf($store);

        $seriesBefore = CounterSequence::query()
            ->where('counter_id', $claimed['counter']->id)
            ->where('doc_type', 'invoice')
            ->value('next_number');

        // ONL-001 / DOC-001: a number the screen printed is a display, never a
        // reservation. The book takes the store's next number and the counter's
        // own series is left exactly where it was.
        $this->bill($store, $fixture, 'C01', [
            'external_id' => 'shown_inv_1042',
            'invoice_number' => 'C01-INV-01042',
        ])->assertStatus(201)->assertJsonPath('invoice.invoice_number', $this->docNo('INV', $fy, 1));

        $this->assertSame($seriesBefore, CounterSequence::query()
            ->where('counter_id', $claimed['counter']->id)
            ->where('doc_type', 'invoice')
            ->value('next_number'));

        $this->bill($store, $fixture, 'C01')
            ->assertStatus(201)
            ->assertJsonPath('invoice.invoice_number', $this->docNo('INV', $fy, 2));
    }

    public function test_a_repeated_client_number_never_duplicates_a_serial(): void
    {
        $store = $this->store('NUMB07');
        $this->claim($store, 'C01');
        $fixture = $this->product($store);
        $fy = $this->financialYearOf($store);

        $this->bill($store, $fixture, 'C01', ['external_id' => 'inv_twice_1', 'invoice_number' => 'C01-INV-1050'])
            ->assertStatus(201);

        // The till lost its screen state and sends the same spelling again.
        $second = $this->bill($store, $fixture, 'C01', ['external_id' => 'inv_twice_2', 'invoice_number' => 'C01-INV-1050'])
            ->assertStatus(201)
            ->json('invoice.invoice_number');

        $this->assertSame($this->docNo('INV', $fy, 2), $second);
        $this->assertSame(0, Invoice::where('store_id', $store->id)->where('invoice_number', 'C01-INV-1050')->count());
        $this->assertSame(2, Invoice::query()->count());
    }

    public function test_the_till_receives_the_numbering_defaults_with_the_rest_of_the_settings(): void
    {
        $store = $this->store('NUMB08');
        $this->numberStore($store, ['invoice' => ['width' => 6, 'pad' => true]]);
        $claimed = $this->claim($store, 'C01');

        $sequences = $this->getJson('/api/settings', ['X-Device-Token' => $claimed['token']])
            ->assertOk()
            ->json('sequences');

        // The till is shown the live series the next invoice is numbered from.
        $this->assertSame(['suffix' => '', 'width' => 6, 'padZeros' => true], $sequences['numbering']['invoice']);
        $this->assertStringStartsWith('INV/', $sequences['invoicePrefix']);
    }
}
