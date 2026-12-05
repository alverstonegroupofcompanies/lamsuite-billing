<?php

namespace App\Console\Commands;

use App\Models\Store;
use App\Services\DocumentNumbering\LegacyNumberConflict;
use App\Services\DocumentNumbering\LegacyNumberMigrator;
use App\Services\Sync\OfflineWorkOutstanding;
use Illuminate\Console\Command;

/**
 * T7.2 / T7.3 — hand a store's numbering over to the server.
 *
 * ```
 * numbering:migrate --store=7                    # plan only, writes nothing
 * numbering:migrate --store=7 --dry-run=false     # switch that store
 * numbering:migrate --dry-run=false --out=…       # switch every active store, keep proofs
 * ```
 *
 * A store whose legacy book used one serial twice is refused whole, and the run
 * exits non-zero with those rows listed so the owner reconciles them and re-runs.
 */
class NumberingMigrateCommand extends Command
{
    protected $signature = 'numbering:migrate
        {--store= : Migrate one store id (default: every active store)}
        {--dry-run= : Defaults to true; pass false to actually write (T7.3)}
        {--out= : Write the proof report to this file path}
        {--json : Print the proof report as JSON}';

    protected $description = 'File legacy document numbers and start the server-owned series above them';

    public function handle(LegacyNumberMigrator $migrator): int
    {
        $storeId = $this->option('store');

        if ($storeId !== null && !is_numeric($storeId)) {
            $this->error('--store must be a store id.');

            return self::FAILURE;
        }

        $apply = !$this->dryRun();

        $stores = $storeId !== null
            ? Store::where('id', (int) $storeId)->get()
            : Store::where('is_active', true)->orderBy('id')->get();

        if ($stores->isEmpty()) {
            $this->error('No store matches the request.');

            return self::FAILURE;
        }

        if ($apply) {
            $this->warn('Applying: legacy numbers are filed and the sequences are written.');
        } else {
            $this->line('Dry run: nothing is written. Re-run with --dry-run=false to switch the store.');
        }

        $proofs = [];
        $blocked = [];

        foreach ($stores as $store) {
            try {
                $proof = $migrator->migrate((int) $store->id, $apply);
                $proofs[] = $proof;

                $this->table(
                    ['Store', 'Type', 'FY', 'Prefix', 'Legacy rows', 'Min', 'Max', 'Duplicates', 'Series starts at'],
                    array_map(fn (array $row) => [
                        $row['store_id'],
                        $row['doc_type'],
                        $row['financial_year'],
                        $row['prefix'],
                        $row['count'],
                        $row['min_serial'] ?? '—',
                        $row['max_serial'] ?? '—',
                        $row['duplicates'],
                        $apply ? $row['next_number'] : $row['proposed_start'],
                    ], $proof['series'])
                );
            } catch (LegacyNumberConflict $conflict) {
                $blocked[] = (int) $store->id;

                $this->error("Store {$store->id} cannot switch: " . count($conflict->rows()) . ' legacy number(s) are used twice.');

                foreach ($conflict->rows() as $row) {
                    $this->line(sprintf(
                        '  %s / %s serial %d — %s on documents %s',
                        $row['doc_type'],
                        $row['financial_year'],
                        $row['serial'],
                        implode(' or ', $row['numbers']),
                        implode(', ', $row['ids']),
                    ));
                }
            } catch (OfflineWorkOutstanding $outstanding) {
                $blocked[] = (int) $store->id;

                $this->error("Store {$store->id} cannot switch: " . count($outstanding->items) . ' offline item(s) are still unresolved, so its numbering stays as it is.');

                foreach ($outstanding->items as $item) {
                    $this->line(sprintf(
                        '  %s — counter %s, %d item(s), last reported %s. Resolve by: %s',
                        $item['kind'],
                        $item['counter'] ?? ('#' . $item['counter_id']),
                        $item['pending'],
                        $item['reported_at'],
                        $item['resolution'],
                    ));
                }
            }
        }

        if ($proofs !== [] && ($this->option('out') || $this->option('json'))) {
            $payload = count($proofs) === 1 ? $proofs[0] : ['store_id' => null, 'stores' => $proofs];

            if ($this->option('json')) {
                $this->line(json_encode($payload, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
            }

            if ($path = $this->option('out')) {
                file_put_contents((string) $path, json_encode($payload, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
                $this->comment('Proof report written to ' . $path);
            }
        }

        if ($blocked !== []) {
            $this->error(count($blocked) . ' store(s) were refused; nothing was written for them.');
            $this->line('Reconcile the duplicated numbers and clear the offline work, then run numbering:migrate again.');

            return self::FAILURE;
        }

        $series = array_sum(array_map(fn (array $proof) => count($proof['series']), $proofs));

        $this->info(($apply ? 'Switched ' : 'Planned ') . $series . ' series across ' . $stores->count() . ' store(s).');

        return self::SUCCESS;
    }

    private function dryRun(): bool
    {
        $option = $this->option('dry-run');

        if ($option === null) {
            return true;
        }

        return filter_var($option, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE) ?? true;
    }
}
