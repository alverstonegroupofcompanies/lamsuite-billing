<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use PDO;
use Tests\TestCase;

/**
 * SET-02: a seed is demo data, not a developer's desktop import. The import is
 * an explicit command, and re-running it matches on the unique key
 * (store_id, barcode) so it cannot collide with itself.
 */
class FreshSeedTest extends TestCase
{
    use RefreshDatabase;

    private ?string $fixture = null;

    protected function tearDown(): void
    {
        if ($this->fixture !== null && file_exists($this->fixture)) {
            unlink($this->fixture);
        }

        parent::tearDown();
    }

    public function test_database_seeder_does_not_run_the_desktop_import(): void
    {
        Artisan::spy();

        (new \Database\Seeders\DatabaseSeeder())->run();

        Artisan::shouldNotHaveReceived('call');
        $this->assertTrue(Store::where('code', 'STORE-01')->exists());
    }
}
