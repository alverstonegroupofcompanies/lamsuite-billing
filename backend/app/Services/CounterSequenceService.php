<?php

namespace App\Services;

use App\Models\CompanySetting;
use App\Models\Counter;
use App\Models\CounterSequence;
use InvalidArgumentException;

/**
 * CNT-014 — the read side of the counter's historic number series.
 *
 * `counter_sequences` is frozen (ONL-001, DOC-002): the store server numbers
 * every document from one continuous series, so a workstation can no longer run
 * ahead of it. This class answers what a counter's series looked like — for the
 * boot manifest an older till still reads, for the migration survey (T7.1–T7.3)
 * and for the audit commands — and it writes nothing. A number is drawn by
 * `App\Services\DocumentNumbering\NumberAllocator`, never from here.
 */
class CounterSequenceService
{
    /** The series every counter held, with the tail its prefix ends in. */
    public const DOC_TAILS = [
        'invoice' => 'INV',
        'sales_return' => 'SR',
        'quotation' => 'QUO',
        'purchase_bill' => 'PUR',
        'receipt' => 'REC',
        'stock_adjustment' => 'ADJ',
        'stock_transfer' => 'TRF',
    ];

    /** Names tills, print templates and older builds use for the same series. */
    public const DOC_TYPE_ALIASES = [
        'bill' => 'invoice',
        'sales' => 'invoice',
        'return' => 'sales_return',
        'credit_note' => 'sales_return',
        'creditnote' => 'sales_return',
        'sales-return' => 'sales_return',
        'estimate' => 'quotation',
        'quotation_request' => 'quotation',
        'purchase' => 'purchase_bill',
        'inward' => 'purchase_bill',
        'payment' => 'receipt',
        'receipt_voucher' => 'receipt',
        'adjustment' => 'stock_adjustment',
        'stock-adjustment' => 'stock_adjustment',
        'transfer' => 'stock_transfer',
        'stock-transfer' => 'stock_transfer',
    ];

    public const DEFAULT_START = 1001;

    public function currentFinancialYear(): string
    {
        $month = (int) date('n');
        $year = (int) date('Y');

        return $month >= 4
            ? $year . '-' . substr((string) ($year + 1), -2)
            : ($year - 1) . '-' . substr((string) $year, -2);
    }

    /** Canonical name for anything the field calls a document type, or null. */
    public static function normalizeDocType(?string $docType): ?string
    {
        $key = strtolower(trim((string) $docType));

        if ($key === '') {
            return null;
        }

        if (isset(self::DOC_TAILS[$key])) {
            return $key;
        }

        return self::DOC_TYPE_ALIASES[$key] ?? null;
    }

    /** The series a stored document row belongs to, by its module key. */
    public static function forModuleKey(?string $moduleKey): ?string
    {
        return self::normalizeDocType($moduleKey);
    }

    /** A number the counter wrote in the dark, never a book number. */
    public static function isTemporary(?string $number): bool
    {
        $number = trim((string) $number);

        return $number !== '' && (bool) preg_match('/^(TEMP|TMP|OFFLINE)[-_]/i', $number);
    }

    public function prefixFor(Counter $counter, string $docType): string
    {
        return "{$counter->counter_code}-" . self::DOC_TAILS[$docType];
    }

    /** Which store numbering series a counter doc type inherits its default from. */
    public const SERIES_OF_DOC_TYPE = [
        'invoice' => 'invoice',
        'sales_return' => 'sales_return',
        'purchase_return' => 'purchase_return',
        'purchase_bill' => 'purchase',
        'quotation' => 'quotation',
        'receipt' => 'receipt',
        'stock_adjustment' => 'adjustment',
        'stock_transfer' => 'transfer',
    ];

    /** @var array<int, array<string, mixed>> store_id => the store's per-series numbering rules */
    private array $storeNumberingCache = [];

    /**
     * The numbering rule in either shape the panels write it (`suffix`/`serial_suffix`,
     * `width`/`serial_width`/`digits`, `pad`/`padZeros`/`pad_zeros`), or null when it sets nothing.
     *
     * @return array{suffix:?string,width:?int,pad:bool}|null
     */
    public static function normalizeNumbering(mixed $raw): ?array
    {
        if (!is_array($raw)) {
            return null;
        }

        $suffix = $raw['suffix'] ?? $raw['serial_suffix'] ?? null;
        $width = $raw['width'] ?? $raw['serial_width'] ?? $raw['digits'] ?? null;
        $pad = $raw['pad'] ?? $raw['padZeros'] ?? $raw['pad_zeros'] ?? null;

        if ($suffix === null && $width === null && $pad === null) {
            return null;
        }

        return [
            'suffix' => $suffix === null ? null : trim((string) $suffix),
            'width' => is_numeric($width) && (int) $width > 0 ? (int) $width : null,
            'pad' => filter_var($pad, FILTER_VALIDATE_BOOLEAN),
        ];
    }

    /** The store's own numbering defaults, as `company_settings.sequences.numbering` holds them. */
    public function storeNumbering(int $storeId): array
    {
        if (!array_key_exists($storeId, $this->storeNumberingCache)) {
            $sequences = CompanySetting::where('store_id', $storeId)
                ->where('key', 'sequences')
                ->value('value');

            $numbering = is_array($sequences) ? ($sequences['numbering'] ?? null) : null;
            $this->storeNumberingCache[$storeId] = is_array($numbering) ? $numbering : [];
        }

        return $this->storeNumberingCache[$storeId];
    }

    /**
     * How one series renders its serial: the counter's own rule when it carries one, the store's
     * default for that series otherwise, and nothing at all when neither is set — which prints the
     * bare number exactly as it did before rules existed.
     *
     * @return array{suffix:?string,width:?int,pad:bool}
     */
    public function ruleFor(CounterSequence $sequence): array
    {
        $rule = self::normalizeNumbering($sequence->numbering);

        if ($rule === null) {
            $series = self::SERIES_OF_DOC_TYPE[$sequence->doc_type] ?? $sequence->doc_type;
            $rule = self::normalizeNumbering($this->storeNumbering((int) $sequence->store_id)[$series] ?? null);
        }

        return $rule ?? ['suffix' => null, 'width' => null, 'pad' => false];
    }

    /**
     * The serial as it prints. `width` is a minimum, never a fixed length: a serial that has grown
     * past it keeps every digit, because truncating would hand out a number the book already holds.
     */
    public static function formatSerial(int $number, array $rule): string
    {
        $digits = (string) abs($number);
        $width = max((int) ($rule['width'] ?? 0), strlen($digits));

        if (!empty($rule['pad']) && strlen($digits) < $width) {
            $digits = str_pad($digits, $width, '0', STR_PAD_LEFT);
        }

        return ($number < 0 ? '-' : '') . $digits . trim((string) ($rule['suffix'] ?? ''));
    }

    /** The whole document number of a series: `PREFIX-SERIAL`. */
    public function formatNumber(CounterSequence $sequence, int $number): string
    {
        $serial = self::formatSerial($number, $this->ruleFor($sequence));
        $prefix = rtrim(trim((string) $sequence->prefix), '-');

        return $prefix === '' ? $serial : "{$prefix}-{$serial}";
    }

    /** The rule as the till receives it, under the key names its own formatter reads. */
    public function ruleFields(CounterSequence $sequence): array
    {
        $rule = $this->ruleFor($sequence);

        return [
            'suffix' => $rule['suffix'],
            'serial_width' => $rule['width'],
            'pad_zeros' => $rule['pad'],
        ];
    }

    /** @return list<string> every canonical doc type, in order */
    public static function docTypes(): array
    {
        return array_keys(self::DOC_TAILS);
    }

    /** The whole set for one financial year — what a till boots from. */
    public function manifest(Counter $counter, ?string $financialYear = null): array
    {
        $fy = $financialYear ?: $this->currentFinancialYear();

        $rows = CounterSequence::where('counter_id', $counter->id)
            ->where('financial_year', $fy)
            ->get()
            ->keyBy('doc_type');

        $items = [];

        foreach (self::DOC_TAILS as $docType => $tail) {
            $row = $rows->get($docType);

            $items[] = array_merge([
                'counter_id' => (int) $counter->id,
                'doc_type' => $docType,
                'financial_year' => $fy,
                'prefix' => $row?->prefix ?? $this->prefixFor($counter, $docType),
                'next_number' => (int) ($row?->next_number ?? self::DEFAULT_START),
            ], $row ? $this->ruleFields($row) : ['suffix' => null, 'serial_width' => null, 'pad_zeros' => false]);
        }

        return [
            'counter_id' => (int) $counter->id,
            'counter_code' => $counter->counter_code,
            'financial_year' => $fy,
            'doc_types' => self::docTypes(),
            'items' => $items,
        ];
    }

    /**
     * One frozen series of this counter, or null when the counter never held one. A counter created
     * after the freeze holds no rows: the store's own series numbers its documents.
     */
    public function sequenceFor(Counter $counter, string $docType, ?string $financialYear = null): ?CounterSequence
    {
        $docType = self::normalizeDocType($docType);

        if ($docType === null) {
            throw new InvalidArgumentException('Unknown document type.');
        }

        $fy = $financialYear ?: $this->currentFinancialYear();

        return CounterSequence::where('counter_id', $counter->id)
            ->where('doc_type', $docType)
            ->where('financial_year', $fy)
            ->first();
    }

    /** The number the frozen series had reached, or where it would have started. */
    public function nextNumber(Counter $counter, string $docType, ?string $financialYear = null): int
    {
        return (int) ($this->sequenceFor($counter, $docType, $financialYear)?->next_number ?? self::DEFAULT_START);
    }
}
