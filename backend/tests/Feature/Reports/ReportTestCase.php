<?php

namespace Tests\Feature\Reports;

use App\Models\ActivationKey;
use App\Models\Counter;
use App\Models\Invoice;
use App\Models\InvoiceItem;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/** T1.8: a store, a claimed counter and helpers to file documents and read a report. */
abstract class ReportTestCase extends TestCase
{
    use RefreshDatabase;

    protected Store $store;
    protected Store $other;
    protected string $token;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create(['name' => 'Report Store', 'code' => 'RPS01', 'state_code' => '32', 'is_active' => true]);
        $this->other = Store::create(['name' => 'Other Store', 'code' => 'RPS02', 'state_code' => '32', 'is_active' => true]);

        $counter = Counter::create(['store_id' => $this->store->id, 'counter_code' => 'C01', 'counter_name' => 'Front']);
        $issued = ActivationKey::generateForCounter($counter);
        $this->token = $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'], 'device_uuid' => 'dev-' . uniqid(),
        ])->assertOk()->json('device_token');
    }

    protected function bill(string $number, string $date, float $total, array $extra = [], ?Store $store = null): Invoice
    {
        return Invoice::create(array_merge([
            'store_id' => ($store ?? $this->store)->id,
            'module_key' => 'invoice',
            'invoice_number' => $number,
            'invoice_date' => $date,
            'customer_name' => 'Walk-in',
            'payment_mode' => 'Cash',
            'grand_total' => $total,
            'round_off' => 0,
            'status' => 'issued',
        ], $extra));
    }

    protected function line(Invoice $invoice, array $values): InvoiceItem
    {
        return InvoiceItem::create(array_merge([
            'invoice_id' => $invoice->id, 'product_name' => 'Item', 'qty' => 1, 'unit_price' => 0,
            'gst_percent' => 12, 'tax_amount' => 0, 'total_amount' => 0,
        ], $values));
    }

    protected function report(string $key, array $query = []): TestResponse
    {
        return $this->getJson('/api/till-reports/' . $key . '?' . http_build_query(array_merge([
            'from' => '2026-11-01', 'to' => '2026-11-30',
        ], $query)), ['X-Device-Token' => $this->token]);
    }

    protected function column(TestResponse $res, string $key): array
    {
        return array_column($res->assertOk()->json('rows'), $key);
    }
}
