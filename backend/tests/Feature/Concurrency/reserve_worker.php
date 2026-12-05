<?php

/**
 * One concurrent billing worker for SequenceConcurrencyTest.
 *
 * Every process waits on the same go-file, then reserves its share of numbers
 * through the real allocator, so the test measures MySQL row-lock behaviour and
 * not a simulated queue.
 *
 * argv: store_id, count, ready_file, go_file, out_file
 */

use App\Services\DocumentNumbering\NumberAllocator;
use Illuminate\Support\Facades\DB;

require __DIR__ . '/../../../vendor/autoload.php';

$app = require __DIR__ . '/../../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

[$storeId, $count, $readyFile, $goFile, $outFile] = array_slice($argv, 1, 5);

file_put_contents($readyFile, '1');

$deadline = microtime(true) + 30;
while (!file_exists($goFile)) {
    if (microtime(true) > $deadline) {
        fwrite(STDERR, "worker timed out waiting for go\n");
        exit(2);
    }
    usleep(2000);
}

try {
    $allocator = app(NumberAllocator::class);
    $numbers = [];
    $started = microtime(true);

    for ($i = 0; $i < (int) $count; $i++) {
        $allocation = DB::transaction(
            fn () => $allocator->reserve((int) $storeId, 'sales_invoice', '2026-05-10')
        );
        $numbers[] = $allocation->number;
    }

    file_put_contents($outFile, json_encode([
        'seconds' => microtime(true) - $started,
        'numbers' => $numbers,
    ]));
    exit(0);
} catch (Throwable $e) {
    fwrite(STDERR, get_class($e) . ': ' . $e->getMessage() . "\n");
    exit(1);
}
