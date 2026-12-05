<?php

namespace Tests\Feature;

use App\Models\Invoice;
use App\Models\Party;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * T2.5 / DOC-003 — a draft quotation carries a temporary marker and no book
 * number; issuing it draws the quotation series, and converting it draws the
 * sales_invoice series.
 */
class QuotationDoorTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Party $customer;

    protected function setUp(): void
    {
        parent::setUp();
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Quotation Door Store',
            'code' => 'QTN-01',
            'state_code' => '32',
            'gst_type' => 'regular',
            'tax_mode' => 'exclusive',
            'is_active' => true,
        ]);

        $owner = User::create([
            'store_id' => $this->store->id,
            'name' => 'Quotation Owner',
            'email' => 'quotation.owner@example.in',
            'password' => bcrypt('secret-pass'),
            'role' => 'super_admin',
            'is_active' => true,
        ]);
        Sanctum::actingAs($owner);

        $this->customer = Party::create([
            'store_id' => $this->store->id,
            'type' => 'customer',
            'name' => 'Quotation Customer',
            'opening_balance' => 0,
            'current_balance' => 0,
            'is_active' => true,
        ]);
    }

    private function admin()
    {
        return $this->withHeaders(['X-Store-Id' => (string) $this->store->id]);
    }

    private function payload(array $overrides = []): array
    {
        return array_merge([
            'customer_id' => $this->customer->id,
            'invoice_date' => now()->toDateString(),
            'items' => [
                ['product_name' => 'Estimate Widget', 'qty' => 2, 'unit_price' => 100, 'gst_percent' => 18],
            ],
        ], $overrides);
    }

    public function test_a_draft_gets_no_number_and_issuing_it_draws_the_series(): void
    {
        $draft = $this->admin()->postJson('/api/admin/quotations', $this->payload(['status' => 'draft']))
            ->assertCreated();

        $number = (string) $draft->json('quotation.invoice_number');
        $this->assertStringStartsWith('DRAFT-', $number);
        $this->assertSame(0, DB::table('document_numbers')->where('store_id', $this->store->id)->count());

        $issued = $this->admin()->putJson('/api/admin/quotations/' . $draft->json('quotation.id'), $this->payload(['status' => 'issued']))
            ->assertOk();

        $issuedNumber = (string) $issued->json('quotation.invoice_number');
        $this->assertMatchesRegularExpression('#^QUO/\d{4}-\d{2}/0001$#', $issuedNumber);

        $registry = DB::table('document_numbers')
            ->where('store_id', $this->store->id)
            ->where('doc_type', 'quotation')
            ->where('serial', 1)
            ->first();
        $this->assertNotNull($registry);
        $this->assertSame((int) $draft->json('quotation.id'), (int) $registry->document_id);
        $this->assertSame('invoices', $registry->document_table);
    }

    public function test_an_issued_quotation_keeps_its_number_across_edits(): void
    {
        $created = $this->admin()->postJson('/api/admin/quotations', $this->payload())->assertCreated();
        $number = (string) $created->json('quotation.invoice_number');
        $this->assertMatchesRegularExpression('#^QUO/\d{4}-\d{2}/0001$#', $number);

        $edited = $this->admin()->putJson('/api/admin/quotations/' . $created->json('quotation.id'), $this->payload([
            'items' => [['product_name' => 'Estimate Widget', 'qty' => 3, 'unit_price' => 100, 'gst_percent' => 18]],
        ]))->assertOk();

        $this->assertSame($number, $edited->json('quotation.invoice_number'));
        $this->assertSame(1, DB::table('document_numbers')->where('store_id', $this->store->id)->count());
    }

    public function test_converting_draws_the_invoice_series_not_a_new_quotation_number(): void
    {
        $quotation = $this->admin()->postJson('/api/admin/quotations', $this->payload())->assertCreated();

        $convert = $this->admin()->postJson('/api/admin/quotations/' . $quotation->json('quotation.id') . '/convert')
            ->assertCreated();

        $invoiceNumber = (string) $convert->json('invoice.invoice_number');
        $this->assertMatchesRegularExpression('#^INV/\d{4}-\d{2}/0001$#', $invoiceNumber);

        $invoice = Invoice::where('module_key', 'invoice')->firstOrFail();
        $this->assertSame($invoiceNumber, $invoice->invoice_number);

        $registry = DB::table('document_numbers')
            ->where('store_id', $this->store->id)
            ->where('doc_type', 'sales_invoice')
            ->where('serial', 1)
            ->first();
        $this->assertNotNull($registry);
        $this->assertSame($invoice->id, (int) $registry->document_id);
    }
}
