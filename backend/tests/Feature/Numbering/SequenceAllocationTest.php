<?php

namespace Tests\Feature\Sync;

use PHPUnit\Framework\Attributes\Group;
use Tests\TestCase;

/**
 * T0.3 / R3: the allocation strategy is "increment under the store's row lock,
 * then read it back". Two processes appending at once must never receive the
 * same sequence, and the result must be a contiguous range.
 */
class SequenceAllocationTest extends TestCase
{
    #[Group('spike')]
    public function test_the_allocator_hands_out_unique_sequences_across_processes(): void
    {
        if (!function_exists('pcntl_fork')) {
            $this->markTestSkipped('pcntl is required for the cross-process allocation spike.');
        }

        $dir = sys_get_temp_dir() . '/lamsuite-seq-' . bin2hex(random_bytes(4));
        mkdir($dir);

        try {
            $dbPath = $dir . '/seq.sqlite';
            $pdo = new \PDO('sqlite:' . $dbPath);
            $pdo->exec('PRAGMA journal_mode=WAL');
            $pdo->exec('CREATE TABLE store_sync_states (store_id INTEGER PRIMARY KEY, last_seq INTEGER NOT NULL DEFAULT 0)');
            $pdo->exec('INSERT INTO store_sync_states (store_id, last_seq) VALUES (1, 0)');
            $pdo = null;

            $children = [];
            for ($child = 0; $child < 2; $child++) {
                $pid = pcntl_fork();
                if ($pid === -1) {
                    $this->fail('Could not fork the allocation spike.');
                }

                if ($pid === 0) {
                    $out = [];
                    try {
                        $conn = new \PDO('sqlite:' . $dbPath);
                        $conn->exec('PRAGMA busy_timeout=10000');
                        for ($i = 0; $i < 100; $i++) {
                            $conn->exec('BEGIN IMMEDIATE');
                            $conn->exec('UPDATE store_sync_states SET last_seq = last_seq + 1 WHERE store_id = 1');
                            $out[] = (int) $conn->query('SELECT last_seq FROM store_sync_states WHERE store_id = 1')->fetchColumn();
                            $conn->exec('COMMIT');
                        }
                        file_put_contents($dir . '/child' . $child . '.json', json_encode($out));
                        exit(0);
                    } catch (\Throwable $e) {
                        file_put_contents($dir . '/child' . $child . '.error', $e->getMessage());
                        exit(1);
                    }
                }

                $children[] = $pid;
            }

            foreach ($children as $pid) {
                pcntl_waitpid($pid, $status);
                $this->assertSame(0, pcntl_wexitstatus($status), 'A writer process failed.');
            }

            $all = array_merge(
                json_decode((string) file_get_contents($dir . '/child0.json'), true) ?? [],
                json_decode((string) file_get_contents($dir . '/child1.json'), true) ?? []
            );
            sort($all);

            $this->assertCount(200, $all);
            $this->assertSame(range(1, 200), $all, 'Concurrent allocators produced a duplicate or a gap.');
        } finally {
            foreach (glob($dir . '/*') ?: [] as $file) {
                @unlink($file);
            }
            @rmdir($dir);
        }
    }
}