<?php

namespace Tests\Feature\Sync;

use App\Models\Store;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Tests\TestCase;

/**
 * SYNC-005 / T8.3: every sync door has its own bucket, so a busy counter's push
 * never eats the pulls another counter needs, and a throttled caller is told to
 * back off rather than retry in a tight loop.
 */
class SyncRateLimitTest extends TestCase
{
    use RefreshDatabase;

    private Store $store;

    protected function setUp(): void
    {
        parent::setUp();

        Cache::flush();

        $this->store = Store::create(['name' => 'Limit Store', 'code' => 'LIM-01', 'is_active' => true]);
        $this->actAsClaimedCounterOfRequestedStore();
        $this->withHeader('X-Store-Id', (string) $this->store->id);
    }

    public function test_a_throttled_door_answers_429_with_a_retry_after(): void
    {
        // The checksum door has the smallest budget (one compare per run), so it
        // is the cheapest place to prove the refusal contract.
        for ($i = 0; $i < 60; $i++) {
            $this->getJson('/api/sync/checksums?types[]=product')->assertStatus(200);
        }

        $throttled = $this->getJson('/api/sync/checksums?types[]=product');

        $throttled->assertStatus(429);
        $this->assertNotNull($throttled->headers->get('Retry-After'));

        // A different door is untouched by that counter's checksum budget.
        $this->getJson('/api/sync/pull?types[]=product&epoch=1')->assertStatus(200);
    }

    public function test_pull_notice_checksums_and_push_each_have_their_own_bucket(): void
    {
        $expected = [
            'api/sync/pull' => 'throttle:600,1,sync-pull',
            'api/sync/notice' => 'throttle:120,1,sync-notice',
            'api/sync/checksums' => 'throttle:60,1,sync-checksums',
            'api/sync/push' => 'throttle:300,1,sync-push',
        ];

        foreach ($expected as $uri => $middleware) {
            $found = false;
            foreach (app('router')->getRoutes() as $route) {
                if ($route->uri() === $uri) {
                    $found = in_array($middleware, $route->gatherMiddleware(), true);
                }
            }
            $this->assertTrue($found, "{$uri} should carry {$middleware}.");
        }
    }
}