<?php

namespace App\Services\Migration;

use App\Models\MigrationIdMap;
use App\Models\Party;
use App\Models\Product;
use App\Models\ProductBatch;
use RuntimeException;

/**
 * Narrows a full legacy payload down to one document and the rows it cannot live without.
 *
 * The pipeline imports whatever it is handed, in dependency order, and is idempotent through
 * `migration_id_maps`. A single-record import is therefore the same pipeline fed a smaller
 * payload: the document, its party, the products on its lines (with their group/brand/unit),
 * and a batch row per line batch. Anything this store already holds — mapped by an earlier
 * import, or matched by barcode, name, phone or GSTIN — is left out of the payload so the
 * pipeline links to it instead of rewriting it.
 *
 * No stock moves. Created products and batches carry zero on hand: the bill itself is history
 * and the shelf figure belongs to the store's own count, so importing an old sale or purchase
 * must not shift it.
 */
class MigrationScopeResolver
{
    /**
     * type => [source keys the document may be filed under, map entity, is a note, party type]
     */
    public const TYPES = [
        'invoice' => ['keys' => LegacyRecordNormalizer::SALE_PLAIN_KEYS, 'map' => 'invoice', 'note' => false, 'party' => 'customer'],
        'credit_note' => ['keys' => LegacyRecordNormalizer::SALE_NOTE_KEYS, 'map' => 'invoice', 'note' => true, 'party' => 'customer'],
        'purchase' => ['keys' => LegacyRecordNormalizer::PURCHASE_PLAIN_KEYS, 'map' => 'purchase', 'note' => false, 'party' => 'supplier'],
        'debit_note' => ['keys' => LegacyRecordNormalizer::PURCHASE_NOTE_KEYS, 'map' => 'purchase', 'note' => true, 'party' => 'supplier'],
        'expense' => ['keys' => ['expenses', 'expense_documents'], 'map' => 'expense', 'note' => false, 'party' => null],
        'payment' => ['keys' => ['customer_payments', 'customer_loans'], 'map' => 'payment', 'note' => false, 'party' => 'customer'],
    ];

    private const PARTY_LISTS = ['customer' => 'customers', 'supplier' => 'suppliers'];

    private const LOOKUP_REFS = [
        'group' => ['groups', ['category_id', 'group_id', 'group_external_id']],
        'brand' => ['brands', ['brand_id', 'brand_external_id']],
        'unit' => ['units', ['unit_id', 'unit_external_id']],
    ];

    private LegacyRecordNormalizer $normalizer;

    /** @var array<string, array<int, array>> narrowed rows, keyed by source list */
    private array $out = [];

    /** @var array<int, array<string,mixed>> */
    private array $plan = [];

    /** @var array<int, string> */
    private array $warnings = [];

    /** @var array<string,bool> */
    private array $included = [];

    public function __construct(?LegacyRecordNormalizer $normalizer = null)
    {
        $this->normalizer = $normalizer ?? new LegacyRecordNormalizer();
    }

    /**
     * @return array{source: array, plan: array<int, array<string,mixed>>, warnings: array<int,string>, already_imported: bool}
     */
    public function resolve(int $storeId, array $source, string $type, string $reference): array
    {
        $spec = self::TYPES[$type] ?? throw new RuntimeException("Unsupported record type: {$type}");

        $this->out = [];
        $this->plan = [];
        $this->warnings = [];
        $this->included = [];

        [$listKey, $row] = $this->findDocument($source, $spec, $reference);

        $docId = $this->text($row['id'] ?? null);
        $alreadyImported = $docId !== null && $this->mapped($storeId, $spec['map'], $docId, $this->uuidOf($row)) !== null;

        $number = $this->label($type, $row);
        $this->plan[] = [
            'kind' => $type,
            'label' => $number,
            'old_id' => $docId,
            'status' => $alreadyImported ? 'exists' : 'create',
            'note' => $alreadyImported ? 'This record was imported before; importing it again is refused.' : null,
        ];

        if (!$alreadyImported) {
            $patch = $this->collect($storeId, $source, $type, $spec, $row, true);
            $this->push($listKey, array_merge($row, $patch));
        }

        return [
            'source' => $this->out,
            'plan' => $this->plan,
            'warnings' => $this->warnings,
            'already_imported' => $alreadyImported,
        ];
    }

    /**
     * @return array{0: string, 1: array}
     */
    private function findDocument(array $source, array $spec, string $reference): array
    {
        $reference = trim($reference);
        if ($reference === '') {
            throw new RuntimeException('Give the document id or number to migrate.');
        }

        $byId = [];
        $byNumber = [];
        foreach ($spec['keys'] as $key) {
            foreach (($source[$key] ?? []) as $row) {
                if (!is_array($row)) {
                    continue;
                }
                $handles = array_filter([$this->text($row['id'] ?? null), $this->uuidOf($row)]);
                if (in_array($reference, $handles, true)) {
                    $byId[] = [$key, $row];
                    continue;
                }
                $num = $this->documentNumber($spec, $row);
                if ($num !== null && strcasecmp($num, $reference) === 0) {
                    $byNumber[] = [$key, $row];
                }
            }
        }

        $found = $byId ?: $byNumber;
        if ($found === []) {
            throw new RuntimeException("No {$spec['map']} matching \"{$reference}\" was found in the source.");
        }
        if (count($found) > 1) {
            $ids = implode(', ', array_map(fn ($f) => (string) ($f[1]['id'] ?? '?'), $found));
            throw new RuntimeException("More than one document matches \"{$reference}\" (source ids {$ids}). Use the source id instead of the number.");
        }

        return $found[0];
    }

    private function documentNumber(array $spec, array $row): ?string
    {
        $kind = $spec['map'];
        $doc = $kind === 'invoice' ? $this->normalizer->invoice($row, $spec['note'])
            : ($kind === 'purchase' ? $this->normalizer->purchase($row, $spec['note']) : null);

        return $doc['invoice_number'] ?? $this->text($row['reference_no'] ?? $row['voucher_no'] ?? null);
    }

    private function label(string $type, array $row): string
    {
        $spec = self::TYPES[$type];
        $num = $this->documentNumber($spec, $row);
        $name = ucfirst(str_replace('_', ' ', $type));

        return $num !== null ? "{$name} {$num}" : "{$name} #" . ($row['id'] ?? '?');
    }

    /**
     * Everything the document points at. $withOriginal is false for a document pulled in as a
     * dependency, so a chain of returns cannot drag in the whole ledger.
     */
    private function collect(int $storeId, array $source, string $type, array $spec, array $row, bool $withOriginal): array
    {
        $patch = [];
        $lines = [];
        $partyRef = null;

        if ($spec['map'] === 'invoice') {
            $doc = $this->normalizer->invoice($row, $spec['note']);
            $lines = $doc['items'];
            $partyRef = [
                'id' => $doc['customer_id'], 'uuid' => $doc['customer_external_id'],
                'name' => $doc['customer_name'], 'phone' => $doc['customer_phone'], 'gstin' => $doc['customer_gstin'],
            ];
            if ($withOriginal && $spec['note']) {
                $this->collectOriginalInvoice($storeId, $source, $doc);
            }
        } elseif ($spec['map'] === 'purchase') {
            $doc = $this->normalizer->purchase($row, $spec['note']);
            $lines = $doc['items'];
            $partyRef = [
                'id' => $doc['supplier_id'], 'uuid' => $doc['supplier_external_id'] ?? null,
                'name' => $doc['supplier_name'], 'phone' => $doc['supplier_phone'] ?? null, 'gstin' => $doc['supplier_gstin'],
            ];
        } elseif ($spec['map'] === 'payment') {
            $partyRef = [
                'id' => $row['customer_id'] ?? null,
                'uuid' => $row['customer_external_id'] ?? $row['customer_uuid'] ?? null,
                'name' => $row['customer_name'] ?? $row['party_name'] ?? null,
                'phone' => $row['customer_phone'] ?? $row['phone'] ?? null,
                'gstin' => $row['customer_gstin'] ?? $row['gstin'] ?? null,
            ];
        }

        if ($spec['party'] !== null && $partyRef !== null) {
            $patch = $this->collectParty($storeId, $source, $spec['party'], $partyRef);
        }

        foreach ($lines as $line) {
            $this->collectProduct($storeId, $source, $line, $spec['map'] === 'purchase');
        }

        return $patch;
    }

    private function collectOriginalInvoice(int $storeId, array $source, array $doc): void
    {
        $id = $doc['original_invoice_id'] ?? null;
        $number = trim((string) ($doc['original_invoice_number'] ?? ''));
        if (($id === null || $id === '') && $number === '') {
            return;
        }

        if ($id !== null && $id !== '' && $this->mapped($storeId, 'invoice', (string) $id, null) !== null) {
            $this->plan[] = ['kind' => 'original_invoice', 'label' => "Original invoice #{$id}", 'old_id' => (string) $id, 'status' => 'exists', 'note' => null];

            return;
        }
        if ($number !== '' && \App\Models\Invoice::where('store_id', $storeId)->where('invoice_number', $number)->exists()) {
            $this->plan[] = ['kind' => 'original_invoice', 'label' => "Original invoice {$number}", 'old_id' => $id === null ? null : (string) $id, 'status' => 'exists', 'note' => null];

            return;
        }

        $spec = self::TYPES['invoice'];
        foreach ($spec['keys'] as $key) {
            foreach (($source[$key] ?? []) as $cand) {
                if (!is_array($cand)) {
                    continue;
                }
                $matchesId = $id !== null && $id !== '' && (string) ($cand['id'] ?? '') === (string) $id;
                $matchesNo = $number !== '' && strcasecmp((string) $this->documentNumber($spec, $cand), $number) === 0;
                if (!$matchesId && !$matchesNo) {
                    continue;
                }
                $this->plan[] = ['kind' => 'original_invoice', 'label' => $this->label('invoice', $cand), 'old_id' => $this->text($cand['id'] ?? null), 'status' => 'create', 'note' => 'The return points at this bill, so it comes along.'];
                $patch = $this->collect($storeId, $source, 'invoice', $spec, $cand, false);
                $this->push($key, array_merge($cand, $patch));

                return;
            }
        }

        $this->warnings[] = 'The original bill this return was filed against is not in the source, so the credit note will import without its link.';
    }

    /**
     * @return array<string,mixed> identity fields to write onto the document when the party
     *         already exists here, so the pipeline links to it by phone, GSTIN or name instead
     *         of needing the party row (which it would rewrite).
     */
    private function collectParty(int $storeId, array $source, string $type, array $ref): array
    {
        $label = trim((string) ($ref['name'] ?? ''));
        $id = $ref['id'] === null ? null : (string) $ref['id'];
        $uuid = $this->text($ref['uuid'] ?? null);

        if (($id !== null && $this->mapped($storeId, $type, $id, $uuid)) || ($id === null && $uuid !== null && $this->mapped($storeId, $type, $uuid, $uuid))) {
            $this->plan[] = ['kind' => $type, 'label' => $label !== '' ? $label : "#{$id}", 'old_id' => $id, 'status' => 'exists', 'note' => null];

            return [];
        }

        $row = null;
        foreach (($source[self::PARTY_LISTS[$type]] ?? []) as $cand) {
            if (!is_array($cand)) {
                continue;
            }
            $cid = $this->text($cand['id'] ?? null);
            if (($id !== null && $cid === $id) || ($uuid !== null && in_array($uuid, array_filter([$cid, $this->uuidOf($cand)]), true))) {
                $row = $cand;
                break;
            }
        }

        $name = trim((string) ($row['name'] ?? $label));
        $phone = (string) ($row['phone'] ?? $row['mobile'] ?? $ref['phone'] ?? '');
        $gstin = (string) ($row['gstin'] ?? $ref['gstin'] ?? '');
        if ($this->partyExists($storeId, $type, $name, $phone, $gstin)) {
            $this->plan[] = ['kind' => $type, 'label' => $name, 'old_id' => $id, 'status' => 'exists', 'note' => 'Matched an existing party by phone, GSTIN or name.'];

            return array_filter([
                "{$type}_name" => $name !== '' ? $name : null,
                "{$type}_phone" => trim($phone) !== '' ? $phone : null,
                "{$type}_gstin" => trim($gstin) !== '' ? $gstin : null,
            ]);
        }

        if ($row === null) {
            if ($name === '') {
                $this->warnings[] = "The document names no {$type} the source can supply; it will import without one.";

                return [];
            }
            $this->plan[] = ['kind' => $type, 'label' => $name, 'old_id' => $id, 'status' => 'create', 'note' => 'Not in the source list; created from the name on the bill.'];

            return [];
        }

        $this->push(self::PARTY_LISTS[$type], $row);
        $this->plan[] = ['kind' => $type, 'label' => $name, 'old_id' => $id, 'status' => 'create', 'note' => null];

        return [];
    }

    private function partyExists(int $storeId, string $type, string $name, string $phone, string $gstin): bool
    {
        $q = Party::where('store_id', $storeId)->where('type', $type);
        $digits = substr(preg_replace('/\D/', '', $phone) ?? '', -10);
        $gstin = strtoupper(trim($gstin));

        return (strlen($digits) === 10 && (clone $q)->whereRaw("substr(replace(replace(coalesce(phone, ''), ' ', ''), '-', ''), -10) = ?", [$digits])->exists())
            || ($gstin !== '' && (clone $q)->whereRaw('upper(gstin) = ?', [$gstin])->exists())
            || (trim($name) !== '' && (clone $q)->whereRaw('lower(trim(name)) = ?', [strtolower(trim($name))])->exists());
    }

    private function collectProduct(int $storeId, array $source, array $line, bool $isPurchase): void
    {
        $id = $line['product_id'] === null ? null : (string) $line['product_id'];
        $uuid = $this->text($line['product_external_id'] ?? null);
        $name = trim((string) ($line['product_name'] ?? ''));
        $barcode = trim((string) ($line['barcode'] ?? ''));
        if ($id === null && $uuid === null && ($name === '' || strcasecmp($name, 'Item') === 0)) {
            return;
        }

        $existing = $this->existingProductId($storeId, $id, $uuid, $barcode, $name);
        $row = null;
        if ($existing === null) {
            $row = $this->findProductRow($source, $id, $uuid, $barcode, $name);
            if ($row === null) {
                $row = $this->stubProduct($line, $isPurchase);
                $this->warnings[] = "\"{$name}\" is not in the source catalog; a product was created from the bill line alone (name, barcode, MRP, GST), so complete its details afterwards.";
            }
        }

        $key = $id ?? $uuid ?? 'n:' . strtolower($name);
        if (!isset($this->included["product:{$key}"])) {
            $this->included["product:{$key}"] = true;
            $this->plan[] = [
                'kind' => 'product',
                'label' => $name !== '' ? $name : "#{$id}",
                'old_id' => $id,
                'status' => $existing !== null ? 'exists' : 'create',
                'note' => $existing !== null ? null : 'Created with zero stock.',
            ];

            if ($row !== null) {
                $this->collectLookups($storeId, $source, $row);
                $this->push('products', $this->withoutStock($row));
            }
        }

        $batchNo = trim((string) ($line['batch_no'] ?? ''));
        if ($batchNo === '') {
            return;
        }
        $batchKey = "batch:{$key}:" . strtolower($batchNo);
        if (isset($this->included[$batchKey])) {
            return;
        }
        $this->included[$batchKey] = true;

        if ($existing !== null && ProductBatch::where('store_id', $storeId)->where('product_id', $existing)->where('batch_no', $batchNo)->exists()) {
            return;
        }

        $productRef = $row['id'] ?? $id;
        $this->push('product_batches', array_filter([
            'id' => 'scope-batch:' . md5($key . '|' . strtolower($batchNo)),
            'product_id' => $productRef,
            'product_name' => $name,
            'barcode' => $barcode !== '' ? $barcode : null,
            'batch_no' => $batchNo,
            'expiry_date' => $line['expiry_date'] ?? null,
            'mrp' => $line['mrp'] ?? 0,
            'purchase_rate' => $isPurchase ? ($line['unit_price'] ?? 0) : 0,
            'selling_rate' => $isPurchase ? 0 : ($line['unit_price'] ?? 0),
            'stock_qty' => 0,
        ], fn ($v) => $v !== null));
        $this->plan[] = ['kind' => 'batch', 'label' => "{$name} · {$batchNo}", 'old_id' => null, 'status' => 'create', 'note' => 'Created with zero stock.'];
    }

    private function existingProductId(int $storeId, ?string $id, ?string $uuid, string $barcode, string $name): ?int
    {
        foreach (array_filter([$id, $uuid]) as $ref) {
            $mapped = $this->mapped($storeId, 'product', $ref, $uuid);
            if ($mapped !== null) {
                return (int) $mapped;
            }
        }
        if ($barcode !== '') {
            $found = Product::where('store_id', $storeId)->where('barcode', $barcode)->value('id');
            if ($found !== null) {
                return (int) $found;
            }
        }
        if ($name !== '' && strcasecmp($name, 'Item') !== 0) {
            $found = Product::where('store_id', $storeId)->whereRaw('lower(trim(name)) = ?', [strtolower($name)])->value('id');
            if ($found !== null) {
                return (int) $found;
            }
        }

        return null;
    }

    private function findProductRow(array $source, ?string $id, ?string $uuid, string $barcode, string $name): ?array
    {
        $byHandle = null;
        $byBarcode = null;
        $byName = null;
        foreach (($source['products'] ?? []) as $p) {
            if (!is_array($p)) {
                continue;
            }
            $handles = array_filter([$this->text($p['id'] ?? null), $this->uuidOf($p)]);
            if ($byHandle === null && (($id !== null && in_array($id, $handles, true)) || ($uuid !== null && in_array($uuid, $handles, true)))) {
                $byHandle = $p;
            }
            if ($byBarcode === null && $barcode !== '' && (string) $this->normalizer->barcode($p) === $barcode) {
                $byBarcode = $p;
            }
            if ($byName === null && $name !== '' && strcasecmp(trim((string) ($p['name'] ?? '')), $name) === 0) {
                $byName = $p;
            }
        }

        return $byHandle ?? $byBarcode ?? $byName;
    }

    /** A product the source catalog does not list, rebuilt from what the bill line states. */
    private function stubProduct(array $line, bool $isPurchase): array
    {
        $name = trim((string) ($line['product_name'] ?? 'Item'));
        $barcode = trim((string) ($line['barcode'] ?? ''));

        return array_filter([
            'id' => $line['product_id'] ?? ('stub:' . md5(strtolower($name) . '|' . $barcode)),
            'external_id' => $line['product_external_id'] ?? null,
            'name' => $name,
            'barcode' => $barcode !== '' ? $barcode : null,
            'mrp' => $line['mrp'] ?? 0,
            'sel_rate' => $isPurchase ? 0 : ($line['unit_price'] ?? 0),
            'gst_percent' => $line['gst_percent'] ?? 0,
            'units_per_pack' => $line['units_per_pack'] ?? 1,
        ], fn ($v) => $v !== null);
    }

    private function collectLookups(int $storeId, array $source, array $product): void
    {
        foreach (self::LOOKUP_REFS as $type => [$listKey, $keys]) {
            foreach ($keys as $k) {
                $ref = $this->normalizer->idRef($product, [$k]);
                if ($ref === null) {
                    continue;
                }
                if ($this->mapped($storeId, $type, (string) $ref, null) !== null) {
                    break;
                }
                foreach (($source[$listKey] ?? []) as $cand) {
                    if (!is_array($cand)) {
                        continue;
                    }
                    if (in_array((string) $ref, array_filter([$this->text($cand['id'] ?? null), $this->uuidOf($cand)]), true)) {
                        if (!isset($this->included["{$type}:{$ref}"])) {
                            $this->included["{$type}:{$ref}"] = true;
                            $this->push($listKey, $cand);
                            $this->plan[] = ['kind' => $type, 'label' => (string) ($cand['name'] ?? $ref), 'old_id' => (string) $ref, 'status' => 'create', 'note' => null];
                        }
                        break 2;
                    }
                }
            }
        }
    }

    /** No stock movement: the product and its nested batches arrive empty. */
    private function withoutStock(array $product): array
    {
        unset($product['batches']);
        foreach (['current_stock', 'stock', 'stock_qty', 'qty_on_hand', 'on_hand'] as $k) {
            if (array_key_exists($k, $product)) {
                $product[$k] = 0;
            }
        }

        return $product;
    }

    private function push(string $list, array $row): void
    {
        $this->out[$list][] = $row;
    }

    private function mapped(int $storeId, string $entity, string $oldId, ?string $oldUuid): ?string
    {
        $q = MigrationIdMap::where('store_id', $storeId)->where('entity_type', $entity)
            ->where(function ($w) use ($oldId, $oldUuid) {
                $w->where('old_id', $oldId)->orWhere('old_uuid', $oldId);
                if ($oldUuid !== null && $oldUuid !== '') {
                    $w->orWhere('old_id', $oldUuid)->orWhere('old_uuid', $oldUuid);
                }
            });

        return $q->value('new_id');
    }

    private function uuidOf(array $row): ?string
    {
        return $this->text($row['external_id'] ?? $row['uuid'] ?? $row['guid'] ?? null);
    }

    private function text(mixed $v): ?string
    {
        if ($v === null || !is_scalar($v)) {
            return null;
        }
        $s = trim((string) $v);

        return $s === '' ? null : $s;
    }
}
