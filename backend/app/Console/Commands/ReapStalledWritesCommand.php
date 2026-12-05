<?php

namespace App\Console\Commands;

use App\Models\SyncIdempotencyKey;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * T2.2 / ONL-004: a write that started and never answered keeps its key in
 * progress. This settles it from the only fact that matters — whether the
 * document it named actually landed.
 */
class ReapStalledWritesCommand extends Command
{
    protected $signature = 'writes:reap {--minutes= : Cutoff in minutes} {--json} {--store= : Only this store}';

    protected $description = 'Settle idempotency keys whose worker died without a verdict.';

    public function handle(): int
    {
        $minutes = (int) ($this->option('minutes') ?: config('numbering.write_stall_minutes', 2));
        $cutoff = now()->subMinutes($minutes);

        $query = SyncIdempotencyKey::where('status', 'processing')
            ->where(function ($q) use ($cutoff) {
                $q->whereNull('processing_started_at')->orWhere('processing_started_at', '<', $cutoff);
            });

        if ($store = $this->option('store')) {
            $query->where('store_id', (int) $store);
        }

        $saved = 0;
        $notSaved = 0;

        $query->orderBy('id')->chunkById(200, function ($rows) use (&$saved, &$notSaved) {
            foreach ($rows as $row) {
                if ($this->documentExists($row)) {
                    $row->forceFill([
                        'status' => 'completed',
                        'outcome' => 'saved',
                        'processing_started_at' => null,
                        'expires_at' => now()->addDays(30),
                    ])->save();
                    $saved++;
                } else {
                    $row->forceFill([
                        'status' => 'failed',
                        'outcome' => 'not_saved',
                        'processing_started_at' => null,
                        'expires_at' => now()->addDays(30),
                    ])->save();
                    $notSaved++;
                }
            }
        });

        if ($this->option('json')) {
            $this->line(json_encode(['cutoff_minutes' => $minutes, 'saved' => $saved, 'not_saved' => $notSaved]));
        } else {
            $this->info("Settled {$saved} saved and {$notSaved} not-saved writes stalled for more than {$minutes} minute(s).");
        }

        return self::SUCCESS;
    }

    private function documentExists(SyncIdempotencyKey $row): bool
    {
        $table = (string) $row->document_table;

        if ($table === '' || $table === 'pending' || !preg_match('/^[a-z_]+$/', $table) || !$row->document_id) {
            return false;
        }

        return DB::table($table)->where('id', $row->document_id)->exists();
    }
}
