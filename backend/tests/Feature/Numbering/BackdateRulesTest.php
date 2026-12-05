<?php

namespace Tests\Feature\Numbering;

use App\Exceptions\BusinessRuleException;
use App\Models\Store;
use App\Models\User;
use App\Services\DocumentNumbering\NumberAllocator;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** DOC-011: a series never runs backwards without an audited override. */
class BackdateRulesTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private User $manager;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Backdate Store',
            'code' => 'BD-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
        ]);

        $this->manager = User::create([
            'name' => 'Manager',
            'email' => 'manager@bd.in',
            'password' => bcrypt('password123'),
            'role' => 'store_owner',
            'store_id' => $this->store->id,
        ]);
    }

    private function allocate(string $date, array $options = []): \App\Services\DocumentNumbering\Allocation
    {
        return DB::transaction(
            fn () => app(NumberAllocator::class)->reserve($this->store->id, 'sales_invoice', $date, $options)
        );
    }

    public function test_a_date_before_the_last_document_is_refused(): void
    {
        $this->allocate('2026-05-10');

        try {
            $this->allocate('2026-05-09');
            $this->fail('An earlier date should have been refused.');
        } catch (BusinessRuleException $e) {
            $this->assertSame('DATE_BEFORE_LAST_DOCUMENT', $e->errorCode);
            $this->assertSame('DOC-011', $e->rule);
            $this->assertSame('2026-05-10', $e->context['last_document_date']);
        }
    }

    public function test_the_same_date_is_allowed(): void
    {
        $this->allocate('2026-05-10');
        $second = $this->allocate('2026-05-10');

        $this->assertSame(2, $second->serial);
        $this->assertFalse($second->backdated);
    }

    public function test_an_authorised_override_is_allowed_and_audited(): void
    {
        $this->allocate('2026-05-10');

        $override = $this->allocate('2026-05-09', [
            'allow_backdate' => true,
            'backdate_reason' => 'Bill found in the drawer after closing',
            'actor_id' => $this->manager->id,
        ]);

        $this->assertTrue($override->backdated);

        $audit = DB::table('document_sequence_changes')->first();
        $this->assertNotNull($audit, 'The override must leave an audit row.');
        $this->assertSame($this->manager->id, (int) $audit->actor_id);
        $this->assertStringContainsString('Bill found in the drawer', (string) $audit->reason);
        $this->assertStringContainsString('2026-05-09', (string) $audit->changed_fields);
    }

    public function test_an_override_without_a_reason_is_refused(): void
    {
        $this->allocate('2026-05-10');

        try {
            $this->allocate('2026-05-09', ['allow_backdate' => true]);
            $this->fail('An override without a reason should have been refused.');
        } catch (BusinessRuleException $e) {
            $this->assertSame('DATE_BEFORE_LAST_DOCUMENT', $e->errorCode);
        }

        $this->assertSame(0, DB::table('document_sequence_changes')->count());
    }

    public function test_a_locked_gst_period_refuses_the_document(): void
    {
        DB::table('gst_lock_periods')->insert([
            'store_id' => $this->store->id,
            'period_month' => '2026-05',
            'is_locked' => true,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        try {
            $this->allocate('2026-05-10');
            $this->fail('A locked GST period should refuse the document.');
        } catch (BusinessRuleException $e) {
            $this->assertSame('GST_PERIOD_LOCKED', $e->errorCode);
        }
    }
}
