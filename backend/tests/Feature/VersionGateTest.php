<?php

namespace Tests\Feature;

use App\Models\ActivationKey;
use App\Models\CompanySetting;
use App\Models\Counter;
use App\Models\Invoice;
use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * T4.4 / ONL-007 — a build below the owner's floor may read but not bill; the
 * write door answers 426 APP_VERSION_TOO_OLD and names the minimum.
 */
class VersionGateTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;
    private Counter $counter;
    private string $token;

    protected function setUp(): void
    {
        parent::setUp();

        $this->store = Store::create([
            'name' => 'Version Gate Store',
            'code' => 'VGT01',
            'state_code' => '32',
            'is_active' => true,
        ]);

        $this->counter = Counter::create([
            'store_id' => $this->store->id,
            'counter_code' => 'C01',
            'counter_name' => 'Main Counter',
        ]);

        $issued = ActivationKey::generateForCounter($this->counter);
        $this->token = $this->postJson('/api/counters/claim', [
            'code' => $issued['raw_key'],
            'device_uuid' => 'dev-vgt-01',
        ])->assertOk()->json('device_token');
    }

    private function setMinVersion(string $version, ?int $storeId = null): void
    {
        CompanySetting::create([
            'store_id' => $storeId,
            'key' => 'min_required_desktop_version',
            'value' => ['version' => $version],
        ]);
    }

    private function bill(?string $appVersion): \Illuminate\Testing\TestResponse
    {
        $headers = ['X-Device-Token' => $this->token];

        if ($appVersion !== null) {
            $headers['X-App-Version'] = $appVersion;
        }

        return $this->postJson('/api/invoices', [], $headers);
    }

    public function test_a_build_below_the_floor_is_refused_with_426(): void
    {
        $this->setMinVersion('3.0.0');

        $this->bill('2.5.8')
            ->assertStatus(426)
            ->assertJsonPath('error', 'APP_VERSION_TOO_OLD')
            ->assertJsonPath('min_version', '3.0.0');

        $this->assertSame(0, Invoice::count(), 'a refused bill files nothing');
    }

    public function test_a_build_at_the_floor_bills_normally(): void
    {
        $this->setMinVersion('3.0.0');

        // Past the gate: the empty body is the request's own problem again.
        $this->bill('3.0.0')->assertStatus(422);
    }

    /** ONL-007 / UPG-005 (CR 2026-12-05): an old build does not operate at all — reads included. */
    public function test_an_old_build_is_refused_on_reads_too(): void
    {
        $this->setMinVersion('3.0.0');

        $this->getJson('/api/invoices', ['X-Device-Token' => $this->token, 'X-App-Version' => '2.5.8'])
            ->assertStatus(426)
            ->assertJsonPath('error', 'APP_VERSION_TOO_OLD')
            ->assertJsonPath('min_version', '3.0.0');
    }

    /** The owner still sees an old till on the counters list, and it learns why it is blocked. */
    public function test_an_old_build_still_reports_presence_and_reads_its_context(): void
    {
        $this->setMinVersion('3.0.0');
        $headers = ['X-Device-Token' => $this->token, 'X-App-Version' => '2.5.8'];

        $this->assertNotSame(426, $this->postJson('/api/device-sessions/heartbeat', [], $headers)->getStatusCode());
        $this->getJson('/api/counter/context', $headers)->assertOk();
    }

    /** UPG-005: after cutover a request that does not say its build is treated as an old one. */
    public function test_after_cutover_a_request_without_a_version_is_refused(): void
    {
        $this->setMinVersion('3.0.0');
        config(['desktop.require_version_header' => true]);

        $this->bill(null)
            ->assertStatus(426)
            ->assertJsonPath('error', 'APP_VERSION_TOO_OLD')
            ->assertJsonPath('min_version', '3.0.0');

        $this->getJson('/api/invoices', ['X-Device-Token' => $this->token])->assertStatus(426);
        $this->bill('3.0.0')->assertStatus(422);
    }

    public function test_before_cutover_a_request_without_a_version_is_let_through(): void
    {
        $this->setMinVersion('3.0.0');

        // During the flush window old builds that never sent the header keep
        // working; the cutover switch closes that (test above).
        $this->bill(null)->assertStatus(422);
    }

    public function test_the_store_floor_overrides_the_global_one(): void
    {
        $this->setMinVersion('3.0.0');
        $this->setMinVersion('9.9.9', $this->store->id);

        $this->bill('3.0.0')
            ->assertStatus(426)
            ->assertJsonPath('min_version', '9.9.9');
    }
}
