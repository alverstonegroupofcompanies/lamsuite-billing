<?php

namespace App\Console\Commands;

use App\Models\AuditLog;
use App\Models\MasterLookup;
use App\Models\Store;
use App\Services\Masters\ChargeHeadDefaultsService;
use Illuminate\Console\Command;

/**
 * EXP-02 upgrade step: stores set up before income ledgers existed get the seeded
 * income set (Courier Charges Collected, Other Income) so the sales-side charges
 * section has ledgers to offer. Only income defaults are added; expense heads and
 * any head the owner deleted on purpose are left exactly as they are. Prints every
 * candidate and writes nothing until --apply.
 */
class SeedIncomeLedgersCommand extends Command
{
    protected $signature = 'masters:add-income-ledgers
        {--apply : Write the changes (default is a dry run)}
        {--store= : Limit to one store id}';

    protected $description = 'Add the seeded income ledgers to stores created before sales-side charges existed';

    public function handle(): int
    {
        $apply = (bool) $this->option('apply');
        $defaults = collect(ChargeHeadDefaultsService::DEFAULT_CHARGE_HEADS)
            ->filter(fn (array $def) => ($def['ledger_type'] ?? 'expense') === 'income')
            ->values();

        $stores = Store::query()->orderBy('id');
        if ($this->option('store') !== null) {
            $stores->where('id', (int) $this->option('store'));
        }

        $changes = 0;

        foreach ($stores->get() as $store) {
            $existing = MasterLookup::where('store_id', $store->id)
                ->where('type', 'charge_head')
                ->pluck('name')
                ->map(fn ($name) => mb_strtolower((string) $name))
                ->all();

            $missing = $defaults
                ->reject(fn (array $def) => in_array(mb_strtolower($def['name']), $existing, true))
                ->pluck('name')
                ->all();

            if ($missing === []) {
                continue;
            }

            $changes++;
            $this->line(sprintf(
                '%s store=%d (%s): add %s',
                $apply ? 'APPLY' : 'WOULD',
                $store->id,
                $store->code,
                implode(', ', $missing)
            ));

            if (!$apply) {
                continue;
            }

            $seeded = app(ChargeHeadDefaultsService::class)->seedIncomeDefaultsForStore((int) $store->id);

            AuditLog::log('seed_income_ledgers', 'Store', (string) $store->id, null, [
                'created' => $seeded,
            ], (int) $store->id);
        }

        $this->info($changes === 0
            ? 'Nothing to add.'
            : ($apply ? "Added income ledgers to {$changes} store(s)." : "{$changes} store(s) would change. Re-run with --apply to write them."));

        return self::SUCCESS;
    }
}