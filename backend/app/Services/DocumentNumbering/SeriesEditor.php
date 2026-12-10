<?php

namespace App\Services\DocumentNumbering;

use App\Exceptions\BusinessRuleException;
use App\Models\CompanySetting;
use App\Models\DocumentSequenceChange;
use Illuminate\Support\Facades\DB;

/**
 * The store's Document Sequences screen, applied to the numbers documents get.
 *
 * The till and the admin panel edit a series as PREFIX, start number, digit
 * width, zero fill and suffix (the `sequences` document). This writes that onto
 * the live series of the current financial year — the `document_sequences` row
 * NumberAllocator draws from — and onto the store's numbering template, so the
 * next year opens in the same shape. `forTill()` reads the live series back in
 * the screen's shape, so what Settings previews is what the next document gets.
 *
 * Only what changed is written. A start number may move up or back over numbers
 * never issued, but never onto or below one already issued this year.
 */
class SeriesEditor
{
    /** Till series => [document type, prefix keys, next-number keys]. */
    public const TILL_SERIES = [
        'invoice' => [DocumentTypes::SALES_INVOICE, ['invoicePrefix', 'invoice_prefix'], ['nextInvoiceNumber', 'next_invoice_number']],
        'sales_return' => [DocumentTypes::SALES_RETURN, ['returnPrefix', 'return_prefix'], ['nextReturnNumber', 'next_return_number']],
        'purchase_return' => [DocumentTypes::PURCHASE_RETURN, ['purchaseReturnPrefix', 'purchase_return_prefix'], ['nextPurchaseReturnNumber', 'next_purchase_return_number']],
        'purchase' => [DocumentTypes::PURCHASE_BILL, ['purchasePrefix', 'purchase_prefix'], ['nextPurchaseNumber', 'next_purchase_number']],
        'quotation' => [DocumentTypes::QUOTATION, ['quotationPrefix', 'quotation_prefix'], ['nextQuotationNumber', 'next_quotation_number']],
        'adjustment' => [DocumentTypes::STOCK_ADJUSTMENT, ['adjustmentPrefix', 'adjustment_prefix'], ['nextAdjustmentNumber', 'next_adjustment_number']],
        'transfer' => [DocumentTypes::STOCK_TRANSFER, ['transferPrefix', 'transfer_prefix'], ['nextTransferNumber', 'next_transfer_number']],
    ];

    private const MAX_PREFIX = 24;
    private const MAX_SUFFIX = 12;
    private const MAX_WIDTH = 12;

    public function __construct(
        private readonly SeriesView $view,
        private readonly NumberFormatter $formatter,
        private readonly FinancialYearResolver $years,
    ) {
    }

    /**
     * The live series in the shape the Document Sequences screen edits: both
     * key spellings (the till reads camelCase, the panel snake_case) and the
     * per-series `numbering` rule.
     *
     * @return array<string, mixed>
     */
    public function forTill(int $storeId): array
    {
        $items = collect($this->view->forStore($storeId)['items'])->keyBy('doc_type');
        $out = ['numbering' => []];

        foreach (self::TILL_SERIES as $series => [$type, $prefixKeys, $nextKeys]) {
            $item = $items->get($type);
            if (!$item) {
                continue;
            }
            $current = $this->tillShape($item);
            foreach ($prefixKeys as $key) {
                $out[$key] = $current['prefix'];
            }
            foreach ($nextKeys as $key) {
                $out[$key] = $current['next'];
            }
            $out['numbering'][$series] = [
                'suffix' => $current['suffix'],
                'width' => $current['width'],
                'padZeros' => $current['padZeros'],
            ];
        }

        return $out;
    }

    /**
     * Apply an edited `sequences` document. Returns the series that changed.
     *
     * @param array<string, mixed> $sequences
     * @return list<string> document types that changed
     */
    public function apply(int $storeId, array $sequences, ?int $actorId, string $source): array
    {
        $financialYear = $this->years->resolve($storeId, now());
        $items = collect($this->view->forStore($storeId)['items'])->keyBy('doc_type');
        $rules = is_array($sequences['numbering'] ?? null) ? $sequences['numbering'] : [];

        $plans = [];
        foreach (self::TILL_SERIES as $series => [$type, $prefixKeys, $nextKeys]) {
            $item = $items->get($type);
            if (!$item) {
                continue;
            }
            $current = $this->tillShape($item);
            $wanted = $this->wanted($current, $sequences, $prefixKeys, $nextKeys, is_array($rules[$series] ?? null) ? $rules[$series] : null);

            if ($wanted == $current) {
                continue;
            }

            $plans[$type] = $this->plan($storeId, $type, $financialYear, $series, $item, $current, $wanted);
        }

        if ($plans === []) {
            return [];
        }

        DB::transaction(function () use ($plans, $storeId, $financialYear, $actorId, $source) {
            $template = CompanySetting::where('store_id', $storeId)->where('key', 'numbering')->lockForUpdate()->first();
            $numbering = is_array($template?->value) ? $template->value : [];
            $numbering['series'] = is_array($numbering['series'] ?? null) ? $numbering['series'] : [];

            foreach ($plans as $type => $plan) {
                $row = DB::table('document_sequences')
                    ->where('store_id', $storeId)
                    ->where('doc_type', $type)
                    ->where('financial_year', $financialYear)
                    ->lockForUpdate()
                    ->first();

                // Checked again under the lock: a document may have committed since the plan.
                $this->assertAboveIssued($storeId, $type, $financialYear, $plan['series'], $plan['next']);

                $values = [
                    'prefix' => $plan['prefix'],
                    'padding' => $plan['padding'],
                    'pad_zeros' => $plan['pad_zeros'],
                    'suffix' => $plan['suffix'],
                    'next_number' => $plan['next'],
                    'updated_at' => now(),
                ];

                if ($row) {
                    DB::table('document_sequences')->where('id', $row->id)->update($values + [
                        'version' => (int) $row->version + 1,
                    ]);
                } else {
                    DB::table('document_sequences')->insert($values + [
                        'store_id' => $storeId,
                        'doc_type' => $type,
                        'financial_year' => $financialYear,
                        'start_number' => $plan['next'],
                        'locked_at' => null,
                        'version' => 0,
                        'created_at' => now(),
                    ]);
                }

                // Next year's series opens in the same shape. The prefix template is
                // replaced only when the prefix itself was edited, so an untouched
                // `{FY}` template keeps rolling with the year.
                $entry = is_array($numbering['series'][$type] ?? null) ? $numbering['series'][$type] : [];
                if (array_key_exists('prefix', $plan['changed'])) {
                    $entry['prefix'] = $plan['prefix'];
                }
                $entry['padding'] = $plan['padding'];
                $entry['pad_zeros'] = $plan['pad_zeros'];
                $entry['suffix'] = $plan['suffix'];
                $numbering['series'][$type] = $entry;

                DocumentSequenceChange::create([
                    'store_id' => $storeId,
                    'doc_type' => $type,
                    'financial_year' => $financialYear,
                    'changed_fields' => $plan['changed'],
                    'reason' => "Document Sequences saved from {$source}",
                    'actor_id' => $actorId,
                    'created_at' => now(),
                ]);
            }

            CompanySetting::updateOrCreate(
                ['store_id' => $storeId, 'key' => 'numbering'],
                ['value' => $numbering, 'is_secret' => false]
            );
        });

        return array_keys($plans);
    }

    /** One live series as the screen shows it. */
    private function tillShape(array $item): array
    {
        $padding = (int) $item['padding'];

        return [
            // The screen joins PREFIX-SERIAL itself, so a stored trailing dash is not shown twice.
            'prefix' => preg_replace('/-$/', '', (string) $item['prefix']),
            'next' => (int) $item['next_serial'],
            'suffix' => (string) ($item['suffix'] ?? ''),
            'width' => $padding > 0 ? $padding : null,
            'padZeros' => $padding > 0 && (bool) ($item['pad_zeros'] ?? true),
        ];
    }

    /** What the document asks for, field by field; a field it leaves out keeps its value. */
    private function wanted(array $current, array $sequences, array $prefixKeys, array $nextKeys, ?array $rule): array
    {
        $wanted = $current;

        // Both spellings may arrive with only one of them edited: take the one that differs.
        foreach ($prefixKeys as $key) {
            if (array_key_exists($key, $sequences) && is_scalar($sequences[$key])) {
                $value = trim((string) $sequences[$key]);
                if ($value !== $current['prefix']) {
                    $wanted['prefix'] = preg_replace('/-+$/', '', $value);
                    break;
                }
            }
        }
        foreach ($nextKeys as $key) {
            if (array_key_exists($key, $sequences) && is_numeric($sequences[$key])) {
                $value = (int) $sequences[$key];
                if ($value !== $current['next']) {
                    $wanted['next'] = $value;
                    break;
                }
            }
        }

        if ($rule !== null) {
            $suffix = $rule['suffix'] ?? $rule['serial_suffix'] ?? null;
            if ($suffix !== null && is_scalar($suffix)) {
                $wanted['suffix'] = trim((string) $suffix);
            }

            $hasWidth = false;
            foreach (['width', 'serial_width', 'digits'] as $key) {
                if (array_key_exists($key, $rule)) {
                    $width = $rule[$key];
                    $wanted['width'] = is_numeric($width) && (int) $width > 0 ? (int) $width : null;
                    $hasWidth = true;
                    break;
                }
            }

            foreach (['padZeros', 'pad_zeros', 'pad'] as $key) {
                if (array_key_exists($key, $rule)) {
                    $wanted['padZeros'] = filter_var($rule[$key], FILTER_VALIDATE_BOOLEAN);
                    break;
                }
            }

            if ($hasWidth && $wanted['width'] === null) {
                $wanted['padZeros'] = false;
            }
        }

        // Zero fill means nothing without a width; compare like with like.
        if ($wanted['width'] === null) {
            $wanted['padZeros'] = false;
        }

        return $wanted;
    }

    /** Validate one change and turn it into the stored shape. */
    private function plan(int $storeId, string $type, string $financialYear, string $series, array $item, array $current, array $wanted): array
    {
        $label = ucwords(str_replace('_', ' ', $series));
        $prefix = $wanted['prefix'];
        $suffix = $wanted['suffix'];

        foreach (['prefix' => $prefix, 'suffix' => $suffix] as $field => $value) {
            if ($value !== '' && !preg_match('#^[A-Za-z0-9/-]+$#', $value)) {
                throw new BusinessRuleException(
                    'SERIES_INVALID_CHARACTERS',
                    "{$label} {$field} \"{$value}\" may only use letters, digits, - and /.",
                    'DOC-005',
                    null,
                    $field,
                    'GST document numbers allow only letters, digits, hyphen and slash.'
                );
            }
        }

        // Stored with its separator, as the allocator prints prefix + serial.
        $storedPrefix = $prefix === '' ? '' : (preg_match('#[-/]$#', $prefix) ? $prefix : $prefix . '-');
        if (mb_strlen($storedPrefix) > self::MAX_PREFIX) {
            throw new BusinessRuleException('SERIES_PREFIX_TOO_LONG', "{$label} prefix is longer than " . self::MAX_PREFIX . ' characters.', 'DOC-005', null, 'prefix');
        }
        if (mb_strlen($suffix) > self::MAX_SUFFIX) {
            throw new BusinessRuleException('SERIES_SUFFIX_TOO_LONG', "{$label} suffix is longer than " . self::MAX_SUFFIX . ' characters.', 'DOC-005', null, 'suffix');
        }

        $padding = $wanted['width'] === null ? 0 : min(self::MAX_WIDTH, (int) $wanted['width']);
        $padZeros = $padding > 0 && $wanted['padZeros'];
        $next = (int) $wanted['next'];

        if ($next < 1) {
            throw new BusinessRuleException('SERIES_START_INVALID', "{$label} start number must be 1 or more.", 'DOC-002', null, 'next');
        }

        $this->assertAboveIssued($storeId, $type, $financialYear, $label, $next);

        $sample = $this->formatter->render($storedPrefix, $next, $padding, $padZeros, $suffix);
        if (mb_strlen($sample) > NumberFormatter::MAX_LENGTH) {
            throw new BusinessRuleException(
                'NUMBER_FORMAT_EXCEEDS_LIMIT',
                "{$label} numbers would print as \"{$sample}\", longer than " . NumberFormatter::MAX_LENGTH . ' characters.',
                'DOC-005',
                null,
                'numbering',
                'Shorten the prefix, suffix or digits for this series.'
            );
        }

        $changed = [];
        foreach (['prefix', 'next', 'suffix', 'width', 'padZeros'] as $field) {
            if ($wanted[$field] !== $current[$field]) {
                $changed[$field] = ['from' => $current[$field], 'to' => $wanted[$field]];
            }
        }

        return [
            'series' => $label,
            'prefix' => $storedPrefix,
            'padding' => $padding,
            'pad_zeros' => $padZeros,
            'suffix' => $suffix,
            'next' => $next,
            'changed' => $changed,
        ];
    }

    /** Serials are unique within a year; a start number must clear every one issued. */
    private function assertAboveIssued(int $storeId, string $type, string $financialYear, string $label, int $next): void
    {
        $lastIssued = (int) DB::table('document_numbers')
            ->where('store_id', $storeId)
            ->where('doc_type', $type)
            ->where('financial_year', $financialYear)
            ->max('serial');

        if ($lastIssued > 0 && $next <= $lastIssued) {
            throw new BusinessRuleException(
                'SERIES_START_ALREADY_ISSUED',
                "{$label} numbers up to serial {$lastIssued} are already issued in {$financialYear}. Start at " . ($lastIssued + 1) . ' or higher.',
                'DOC-002',
                null,
                'next',
                'A serial can be issued only once in a financial year.',
                422,
                ['last_issued' => $lastIssued, 'financial_year' => $financialYear]
            );
        }
    }
}
