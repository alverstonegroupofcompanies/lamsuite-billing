<?php

namespace App\Services\Sales;

use App\Models\Invoice;
use App\Models\InvoiceCharge;
use App\Models\InvoiceChargeAllocation;
use App\Models\MasterLookup;
use App\Services\Masters\ChargeHeadDefaultsService;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * EXP-02 on the sale side. An income ledger keyed on an invoice (courier collected, packing,
 * other income) is stored exactly as the shared tax engine priced it: its own row, and the
 * paisa share it was attributed to on every goods line.
 *
 * Nothing here touches stock or the expense register — a charge is revenue and money, never a
 * shelf movement. The engine decides every number; this service only moves money into rows, so
 * the same payload through either write path produces the same paisa (SYNC-007).
 */
class InvoiceChargeService
{
    private const SPREADS = ['value', 'quantity', 'weight'];

    public function __construct(private readonly ChargeHeadDefaultsService $heads)
    {
    }

    /**
     * Validate a payload's income-charge lines against this store's own ledgers (rule R12) and
     * return them in the shape the shared tax engine consumes, with the ledger's presets filled in.
     *
     * @return array<int, array<string, mixed>>
     */
    public function resolveForStore(int $storeId, array $charges, ?string $placeOfSupply = null): array
    {
        $documentPos = $this->cleanPos($placeOfSupply);

        $this->heads->seedDefaultsForStore($storeId);
        $rows = MasterLookup::where('store_id', $storeId)->where('type', 'charge_head')->get();

        $resolved = [];
        foreach (array_values($charges) as $idx => $raw) {
            if (!is_array($raw)) {
                continue;
            }

            $head = $this->findHead($rows, (string) ($raw['head_code'] ?? ''));
            if (!$head) {
                throw ValidationException::withMessages([
                    "charges.{$idx}.head_code" => [
                        'Charge head "' . trim((string) ($raw['head_code'] ?? '')) . '" does not exist in this store (rule R12).',
                    ],
                ]);
            }

            if (!$head->is_active) {
                throw ValidationException::withMessages([
                    "charges.{$idx}.head_code" => ["Charge head \"{$head->name}\" is deactivated in this store."],
                ]);
            }

            // The direction belongs to the ledger: an expense ledger can never be collected
            // from a customer, or its money would land in the wrong half of the books.
            if (($this->preset($head, 'ledger_type') ?? 'expense') !== 'income') {
                throw ValidationException::withMessages([
                    "charges.{$idx}.head_code" => [
                        "\"{$head->name}\" is an expense ledger and cannot be charged on a sale.",
                    ],
                ]);
            }

            $amount = round((float) ($raw['amount'] ?? 0), 2);
            if (abs($amount) < 0.005) {
                continue;
            }

            $allowed = (string) ($this->preset($head, 'allowed_sign') ?? 'positive');
            if (($amount < 0 && $allowed === 'positive') || ($amount > 0 && $allowed === 'negative')) {
                throw ValidationException::withMessages([
                    "charges.{$idx}.amount" => [
                        "\"{$head->name}\" only accepts " . ($allowed === 'positive' ? 'positive' : 'negative') . ' amounts.',
                    ],
                ]);
            }

            $chargePos = $this->cleanPos($raw['place_of_supply'] ?? null);
            if ($chargePos !== null && $documentPos !== null && $chargePos !== $documentPos) {
                throw ValidationException::withMessages([
                    "charges.{$idx}.place_of_supply" => [
                        'A charge is taxed by the place of supply of its invoice, not its own.',
                    ],
                ]);
            }

            $assessable = $this->assessableFor($head, $raw);
            $gst = $raw['gst_percent'] ?? null;

            $resolved[] = [
                'charge_id' => (string) ($raw['external_id'] ?? 'C' . ($idx + 1)),
                'external_id' => ($raw['external_id'] ?? null) ?: null,
                'seq' => count($resolved) + 1,
                'head_code' => $this->headCodeOf($head),
                'head_name' => $head->name,
                'note' => $raw['note'] ?? null,
                'sac_code' => $this->sacOf($raw['sac_code'] ?? null, $head),
                'amount' => $amount,
                'gst_percent' => round((float) ($gst !== null && $gst !== '' ? $gst : ($this->preset($head, 'gst_percent') ?? 0)), 2),
                'cess_percent' => round((float) ($raw['cess_percent'] ?? 0), 2),
                // Income money is attributed to the goods lines so a report can say which sale
                // it belongs to. An assessable charge joins the goods' taxable value instead,
                // and is taxed at the item's own rate — never the ledger's.
                'treatment' => 'add_to_cost',
                'spread_method' => $this->choice($raw['spread_method'] ?? null, $this->preset($head, 'default_spread_method'), self::SPREADS, 'value'),
                'include_in_assessable' => $assessable,
                'place_of_supply' => $chargePos ?? $documentPos,
                'source' => 'manual',
            ];
        }

        return $resolved;
    }

    /**
     * Write the engine's charge numbers onto the invoice.
     *
     * @param array<int, array<string, mixed>> $engineCharges resolved charge lines, same order as the engine result
     * @param array<int, array<string, mixed>> $engineLines   engine lines handed to the engine
     * @param array<string, mixed>             $result        TaxEngine::calculateDocumentTaxes() output
     * @param array<string, int>               $itemIdsByLine engine line_id => invoice_items.id
     */
    public function post(
        Invoice $invoice,
        array $engineCharges,
        array $engineLines,
        array $result,
        array $itemIdsByLine,
        ?int $userId = null,
        ?string $externalKeyPrefix = null
    ): void {
        DB::transaction(function () use ($invoice, $engineCharges, $engineLines, $result, $itemIdsByLine, $userId, $externalKeyPrefix) {
            $linesByLineId = collect($result['lines'] ?? [])->keyBy('line_id');

            // A re-post leaves no trace of the charges it replaced: their rows and the shares
            // they attributed to goods lines both go before the new set is written.
            $incoming = [];
            foreach (array_values($engineCharges) as $i => $resolved) {
                if ($resolved) {
                    $incoming[] = $this->externalIdFor($invoice, $resolved, $externalKeyPrefix, (int) ($resolved['seq'] ?? $i + 1));
                }
            }

            $stale = InvoiceCharge::where('invoice_id', $invoice->id)
                ->when($incoming !== [], fn ($q) => $q->whereNotIn('external_id', $incoming))
                ->pluck('id');

            if ($stale->isNotEmpty()) {
                InvoiceCharge::whereIn('id', $stale->all())->delete();
            }

            foreach (array_values($result['charges'] ?? []) as $i => $calculated) {
                $resolved = $engineCharges[$i] ?? null;
                if (!$resolved) {
                    continue;
                }

                $allocated = round((float) collect($calculated['allocations'] ?? [])->sum('allocated_amount'), 2);

                $charge = InvoiceCharge::updateOrCreate(
                    [
                        'store_id' => (int) $invoice->store_id,
                        'external_id' => $this->externalIdFor($invoice, $resolved, $externalKeyPrefix, (int) ($resolved['seq'] ?? $i + 1)),
                    ],
                    [
                        'invoice_id' => $invoice->id,
                        'seq' => (int) ($resolved['seq'] ?? $i + 1),
                        'head_code' => $resolved['head_code'],
                        'head_name' => $resolved['head_name'],
                        'note' => $resolved['note'],
                        'spread_method' => $calculated['spread_method'],
                        'spread_basis_used' => $calculated['spread_basis_used'],
                        'include_in_assessable' => (bool) ($calculated['include_in_assessable'] ?? false),
                        'place_of_supply' => $resolved['place_of_supply'] ?? ($result['place_of_supply'] ?? null),
                        'sac_code' => $calculated['sac_code'],
                        'amount' => $calculated['amount'],
                        'gst_percent' => $calculated['gst_rate'],
                        'taxable_amount' => $calculated['taxable_amount'],
                        'cgst_amount' => $calculated['cgst_amount'],
                        'sgst_amount' => $calculated['sgst_amount'],
                        'igst_amount' => $calculated['igst_amount'],
                        'cess_amount' => $calculated['cess_amount'],
                        'total_amount' => $calculated['total_amount'],
                        'allocated_amount' => $allocated,
                        'source' => $resolved['source'] ?? 'manual',
                        'created_by' => $userId,
                    ]
                );

                $this->writeAllocations($invoice, $charge, $calculated, $engineLines, $linesByLineId, $itemIdsByLine);
            }
        });
    }

    /**
     * PUR-014, applied to a sale: a signed income line may discount a bill but can never make
     * the customer's payable negative.
     */
    public function assertStaysPayable(array $result): void
    {
        if ((float) ($result['grand_total'] ?? 0) >= 0) {
            return;
        }

        $offending = collect($result['charges'] ?? [])
            ->filter(fn ($c) => (float) $c['amount'] < 0)
            ->map(fn ($c) => $c['head_name'] . ' ' . $c['amount'])
            ->implode(', ');

        throw ValidationException::withMessages([
            'charges' => ['The charges on this invoice would take the payable below zero' . ($offending !== '' ? " ({$offending})" : '') . '.'],
        ]);
    }

    private function writeAllocations(
        Invoice $invoice,
        InvoiceCharge $charge,
        array $calculated,
        array $engineLines,
        $linesByLineId,
        array $itemIdsByLine
    ): void {
        $basis = $this->basisFor($calculated['spread_basis_used'], $engineLines, $linesByLineId);
        $basisTotal = array_sum($basis);

        $keptItems = [];
        foreach ($calculated['allocations'] ?? [] as $allocation) {
            $itemId = $itemIdsByLine[(string) ($allocation['line_id'] ?? '')] ?? null;
            if (!$itemId) {
                continue;
            }
            $keptItems[] = (int) $itemId;

            $basisAmount = (float) ($basis[(string) $allocation['line_id']] ?? 0);

            InvoiceChargeAllocation::updateOrCreate(
                [
                    'invoice_charge_id' => $charge->id,
                    'invoice_item_id' => $itemId,
                ],
                [
                    'store_id' => (int) $invoice->store_id,
                    'basis_amount' => round($basisAmount, 4),
                    'basis_share' => $basisTotal != 0 ? round($basisAmount / $basisTotal, 6) : 0,
                    'allocated_amount' => round((float) $allocation['allocated_amount'], 2),
                    'is_remainder_paisa' => (bool) ($allocation['is_remainder_paisa'] ?? false),
                ]
            );
        }

        if ($keptItems) {
            InvoiceChargeAllocation::where('invoice_charge_id', $charge->id)
                ->whereNotIn('invoice_item_id', $keptItems)
                ->delete();
        }
    }

    private function basisFor(string $basisUsed, array $engineLines, $linesByLineId): array
    {
        $basis = [];

        foreach ($engineLines as $line) {
            $lineId = (string) $line['line_id'];
            $calculated = $linesByLineId->get($lineId);

            $basis[$lineId] = match ($basisUsed) {
                'weight' => (float) ($line['gross_weight_kg'] ?? 0),
                'quantity' => (float) ($calculated['total_units'] ?? 0),
                default => (float) ($calculated['taxable_amount'] ?? 0),
            };
        }

        return $basis;
    }

    /**
     * The till keys its charge lines itself, so a retry re-posts onto the same row instead of
     * duplicating money. A synced bill is namespaced by the till's own bill id because line
     * numbers like "1" repeat across bills.
     */
    private function externalIdFor(Invoice $invoice, array $resolved, ?string $externalKeyPrefix, int $seq): string
    {
        $external = $resolved['external_id'] ?? null;

        if ($external) {
            return $externalKeyPrefix ? $externalKeyPrefix . '|' . $external : $external;
        }

        return 'inv-' . $invoice->id . '-' . $seq;
    }

    private function findHead($rows, string $needle): ?MasterLookup
    {
        $needle = trim($needle);
        if ($needle === '') {
            return null;
        }

        $lower = mb_strtolower($needle);

        return $rows->first(fn ($head) => mb_strtolower((string) $head->code) === $lower)
            ?? $rows->first(fn ($head) => mb_strtolower(trim((string) $head->name)) === $lower);
    }

    private function headCodeOf(MasterLookup $head): string
    {
        return $head->code ?: mb_strtoupper(mb_substr($head->name, 0, 40));
    }

    private function sacOf(?string $payloadSac, MasterLookup $head): ?string
    {
        $sac = trim((string) ($payloadSac ?? ''));
        if ($sac !== '') {
            return $sac;
        }

        $headSac = trim((string) ($this->preset($head, 'sac_code') ?? ''));

        return $headSac !== '' ? $headSac : null;
    }

    private function preset(MasterLookup $head, string $key): ?string
    {
        $config = is_array($head->config) ? $head->config : [];
        $value = $config[$key] ?? null;

        return $value === null || $value === '' ? null : (string) $value;
    }

    /**
     * The payload may state the assessable switch (the till stores it on the charge row);
     * otherwise the ledger's own config decides. Either way the answer is written onto the
     * posted charge, so editing the ledger later cannot restate the invoice.
     */
    private function assessableFor(MasterLookup $head, array $raw): bool
    {
        if (array_key_exists('include_in_assessable', $raw) && $raw['include_in_assessable'] !== null) {
            return filter_var($raw['include_in_assessable'], FILTER_VALIDATE_BOOLEAN);
        }

        return filter_var($this->preset($head, 'include_in_assessable') ?? false, FILTER_VALIDATE_BOOLEAN);
    }

    private function choice(?string $payload, ?string $fallback, array $allowed, string $default): string
    {
        foreach ([$payload, $fallback, $default] as $candidate) {
            if ($candidate !== null && in_array($candidate, $allowed, true)) {
                return $candidate;
            }
        }

        return $default;
    }

    private function cleanPos($value): ?string
    {
        $pos = preg_replace('/\D/', '', (string) ($value ?? ''));

        return $pos === '' ? null : substr(str_pad($pos, 2, '0', STR_PAD_LEFT), 0, 2);
    }
}