<?php

namespace Tests\Feature\Numbering;

use App\Models\CompanySetting;
use App\Models\Store;
use App\Models\User;
use App\Services\DocumentNumbering\NumberAllocator;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The Document Sequences screen (till and panel) is saved to the store's live
 * series, and the next document is numbered exactly as the screen previews.
 */
class SequenceSettingsTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();
        Carbon::setTestNow('2026-12-10 10:00:00');
        $this->actAsClaimedCounterOfRequestedStore();

        $this->store = Store::create([
            'name' => 'Sequence Pharmacy',
            'code' => 'SEQ-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
            'store_type' => 'pharmacy',
        ]);
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    private function allocate(string $type = 'sales_invoice'): string
    {
        return DB::transaction(fn () => app(NumberAllocator::class)->reserve($this->store->id, $type, '2026-12-10'))->number;
    }

    private function saveFromTill(array $sequences)
    {
        $r = $this->withHeader('X-Store-Id', $this->store->id)
            ->withHeader('X-Idempotency-Key', 'seq-' . bin2hex(random_bytes(8)))
            ->postJson('/api/numbering/series', ['sequences' => $sequences]);
        return $r;

    }

    public function test_the_till_saves_a_series_and_the_next_invoice_uses_it(): void
    {
        $this->saveFromTill([
            'invoicePrefix' => 'KL',
            'nextInvoiceNumber' => 1001,
            'numbering' => ['invoice' => ['suffix' => '/A', 'width' => 5, 'padZeros' => true]],
        ])->assertOk()
            ->assertJsonPath('sequences.invoicePrefix', 'KL')
            ->assertJsonPath('sequences.nextInvoiceNumber', 1001)
            ->assertJsonPath('sequences.numbering.invoice.suffix', '/A');

        $this->assertSame('KL-01001/A', $this->allocate());
        $this->assertSame('KL-01002/A', $this->allocate());

        // Other series were not touched.
        $this->assertSame('SRN/2627/000001', $this->allocate('sales_return'));

        $this->assertSame(1, DB::table('document_sequence_changes')->where('doc_type', 'sales_invoice')->count());
    }

    /** `audit_logs.entity_id` holds 50 characters; MySQL fails the request past that. */
    public function test_saving_every_series_at_once_succeeds(): void
    {
        $this->saveFromTill([
            'invoicePrefix' => 'A',
            'returnPrefix' => 'B',
            'purchaseReturnPrefix' => 'C',
            'purchasePrefix' => 'D',
            'quotationPrefix' => 'E',
            'adjustmentPrefix' => 'F',
            'transferPrefix' => 'G',
        ])->assertOk()->assertJsonCount(7, 'changed');

        $audit = DB::table('audit_logs')->where('action', 'update_document_sequences')->sole();
        // SQLite ignores column widths, so the width is asserted here.
        $this->assertLessThanOrEqual(50, strlen((string) $audit->entity_id));
        $this->assertCount(7, json_decode($audit->new_values, true)['doc_types']);
    }

    public function test_the_settings_read_shows_the_live_series(): void
    {
        $this->saveFromTill(['purchasePrefix' => 'PB', 'nextPurchaseNumber' => 40])->assertOk();
        $this->allocate('purchase_bill');

        $this->withHeader('X-Store-Id', $this->store->id)
            ->getJson('/api/settings')
            ->assertOk()
            ->assertJsonPath('sequences.purchasePrefix', 'PB')
            ->assertJsonPath('sequences.purchase_prefix', 'PB')
            ->assertJsonPath('sequences.nextPurchaseNumber', 41);
    }

    public function test_a_start_number_already_issued_is_refused(): void
    {
        $this->saveFromTill(['invoicePrefix' => 'KL', 'nextInvoiceNumber' => 10])->assertOk();
        $this->allocate();
        $this->allocate();

        $this->saveFromTill(['invoicePrefix' => 'KL', 'nextInvoiceNumber' => 11])
            ->assertStatus(422)
            ->assertJsonPath('code', 'SERIES_START_ALREADY_ISSUED');

        $this->assertSame('KL-000012', $this->allocate());
    }

    public function test_a_number_longer_than_gst_allows_is_refused(): void
    {
        $this->saveFromTill([
            'invoicePrefix' => 'VERYLONGPREFIX',
            'numbering' => ['invoice' => ['width' => 6, 'padZeros' => true]],
        ])->assertStatus(422)->assertJsonPath('code', 'NUMBER_FORMAT_EXCEEDS_LIMIT');

        $this->assertSame('INV/2627/000001', $this->allocate());
    }

    public function test_characters_gst_forbids_are_refused(): void
    {
        $this->saveFromTill(['invoicePrefix' => 'IN V#'])
            ->assertStatus(422)
            ->assertJsonPath('code', 'SERIES_INVALID_CHARACTERS');
    }

    public function test_saving_unchanged_settings_changes_nothing(): void
    {
        $read = $this->withHeader('X-Store-Id', $this->store->id)->getJson('/api/settings')->json('sequences');

        $this->saveFromTill($read)->assertOk()->assertJsonPath('changed', []);
        $this->assertSame(0, DB::table('document_sequence_changes')->count());
        $this->assertSame('INV/2627/000001', $this->allocate());
    }

    public function test_the_routine_settings_save_still_cannot_move_numbering(): void
    {
        $this->withHeader('X-Store-Id', $this->store->id)
            ->postJson('/api/settings', ['sequences' => ['invoicePrefix' => 'HACK', 'nextInvoiceNumber' => 9999]])
            ->assertOk();

        $this->assertSame('INV/2627/000001', $this->allocate());
    }

    public function test_the_next_year_opens_in_the_saved_shape(): void
    {
        $this->saveFromTill([
            'invoicePrefix' => 'KL',
            'numbering' => ['invoice' => ['suffix' => '', 'width' => 4, 'padZeros' => true]],
        ])->assertOk();

        $template = CompanySetting::where('store_id', $this->store->id)->where('key', 'numbering')->first()->value;
        $this->assertSame('KL-', $template['series']['sales_invoice']['prefix']);

        $next = DB::transaction(fn () => app(NumberAllocator::class)->reserve($this->store->id, 'sales_invoice', '2027-04-02'))->number;
        $this->assertSame('KL-0001', $next);
    }

    public function test_the_admin_panel_saves_to_the_live_series(): void
    {
        $owner = User::create([
            'name' => 'Owner',
            'email' => 'owner@sequence.in',
            'password' => bcrypt('secret-pass'),
            'role' => 'store_owner',
            'store_id' => $this->store->id,
        ]);
        Sanctum::actingAs($owner);

        $this->postJson('/api/admin/settings', [
            'sequences' => [
                'invoice_prefix' => 'BILL',
                'next_invoice_number' => 5001,
                'numbering' => ['invoice' => ['width' => 4, 'pad' => true]],
            ],
        ])->assertOk();

        $this->assertSame('BILL-5001', $this->allocate());
    }
}
