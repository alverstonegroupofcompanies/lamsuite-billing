<?php

namespace Tests\Feature\Concurrency;

use App\Models\Store;
use Symfony\Component\Process\Process;
use Tests\TestCase;

/**
 * DOC-004 / T1.5: 20 counters reserving at once receive consecutive numbers in
 * commit order, with no duplicate and no gap.
 *
 * MySQL only (MYSQL=1 + phpunit.mysql.xml): SQLite's lockForUpdate() is a no-op,
 * so a green SQLite run would prove nothing about production.
 */
class SequenceConcurrencyTest extends TestCase
{
    private const COUNTERS = 20;
    private const DOCUMENTS = 1000;

    private string $workDir;

    protected function setUp(): void
    {
        parent::setUp();

        if (env('MYSQL') !== '1') {
            $this->markTestSkipped('Set MYSQL=1 with phpunit.mysql.xml to run the concurrency gate.');
        }

        $this->artisan('migrate:fresh');

        $this->workDir = sys_get_temp_dir() . '/lamsuite-seq-' . bin2hex(random_bytes(6));
        mkdir($this->workDir, 0777, true);
    }

    protected function tearDown(): void
    {
        if (isset($this->workDir) && is_dir($this->workDir)) {
            array_map('unlink', glob($this->workDir . '/*'));
            rmdir($this->workDir);
        }

        parent::tearDown();
    }

    public function test_twenty_counters_allocate_consecutive_numbers_without_duplicates(): void
    {
        $store = Store::create([
            'name' => 'Concurrency Store',
            'code' => 'CONC-01',
            'state_code' => '32',
            'is_active' => true,
            'version' => 1,
        ]);

        $workers = [];
        $processes = [];

        for ($i = 0; $i < self::COUNTERS; $i++) {
            $ready = "{$this->workDir}/ready-{$i}";
            $out = "{$this->workDir}/out-{$i}";
            $workers[$i] = ['ready' => $ready, 'out' => $out];

            $process = new Process(
                [PHP_BINARY, __DIR__ . '/reserve_worker.php', (string) $store->id, (string) self::DOCUMENTS, $ready, "{$this->workDir}/go", $out],
                base_path(),
                $this->workerEnv()
            );
            $process->setTimeout(180);
            $process->start();
            $processes[] = $process;
        }

        $deadline = microtime(true) + 30;
        while (count(glob($this->workDir . '/ready-*')) < self::COUNTERS) {
            if (microtime(true) > $deadline) {
                $this->fail('Workers did not reach the starting barrier in time.');
            }
            usleep(10000);
        }

        touch("{$this->workDir}/go");

        $numbers = [];
        $seconds = 0.0;

        foreach ($processes as $index => $process) {
            $process->wait();

            $this->assertTrue(
                $process->isSuccessful(),
                "Worker {$index} failed: " . $process->getErrorOutput()
            );

            $payload = json_decode((string) file_get_contents($workers[$index]['out']), true);
            $this->assertIsArray($payload, "Worker {$index} wrote no result.");
            $numbers = array_merge($numbers, $payload['numbers']);
            $seconds = max($seconds, (float) $payload['seconds']);
        }

        $expected = self::COUNTERS * self::DOCUMENTS;

        $this->assertCount($expected, $numbers);
        $this->assertCount($expected, array_unique($numbers), 'A number was issued twice.');

        $serials = array_map(fn (string $number) => (int) substr($number, strrpos($number, '/') + 1), $numbers);
        sort($serials);

        $this->assertSame(range(1, $expected), $serials, 'The series has a duplicate or a gap.');

        fwrite(STDERR, sprintf(
            "\nConcurrency gate: %d workers x %d = %d numbers in %.2fs (longest worker).\n",
            self::COUNTERS,
            self::DOCUMENTS,
            $expected,
            $seconds
        ));
    }

    /** @return array<string,string> */
    private function workerEnv(): array
    {
        $keys = ['APP_ENV', 'APP_KEY', 'DB_CONNECTION', 'DB_HOST', 'DB_PORT', 'DB_DATABASE', 'DB_USERNAME', 'DB_PASSWORD'];

        $env = ['APP_ENV' => 'testing'];

        foreach ($keys as $key) {
            $value = $_ENV[$key] ?? $_SERVER[$key] ?? getenv($key);

            if (is_string($value) && $value !== '') {
                $env[$key] = $value;
            }
        }

        $env['DB_CONNECTION'] = 'mysql';
        $env['DB_DATABASE'] = $env['DB_DATABASE'] ?? 'lamsuite_test';

        return $env;
    }
}
