<?php

namespace App\Services\DocumentNumbering;

use App\Models\CompanySetting;

/**
 * DOC-005 / DOC-006 / SET-001: the store's numbering policy, read from
 * `company_settings.numbering` and falling back to the pre-CR `sequences`
 * document so an existing store keeps its prefix when it switches.
 *
 * Stored shape:
 *   { "financial_year_start": "04-01",
 *     "series": { "sales_invoice": { "prefix": "INV/{FY}/", "padding": 6,
 *                                    "pad_zeros": true, "start": 1 } } }
 */
class NumberingSettings
{
    private const LEGACY_PREFIX_KEYS = [
        DocumentTypes::SALES_INVOICE => ['invoice_prefix', 'invoicePrefix'],
        DocumentTypes::SALES_RETURN => ['return_prefix', 'returnPrefix'],
        DocumentTypes::QUOTATION => ['quotation_prefix', 'quotationPrefix'],
        DocumentTypes::PURCHASE_BILL => ['purchase_prefix', 'purchasePrefix'],
        DocumentTypes::PURCHASE_RETURN => ['purchase_return_prefix', 'purchaseReturnPrefix'],
        DocumentTypes::STOCK_ADJUSTMENT => ['adjustment_prefix', 'adjustmentPrefix'],
        DocumentTypes::STOCK_TRANSFER => ['transfer_prefix', 'transferPrefix'],
    ];

    private const LEGACY_RULE_KEYS = [
        DocumentTypes::SALES_INVOICE => 'invoice',
        DocumentTypes::SALES_RETURN => 'sales_return',
        DocumentTypes::QUOTATION => 'quotation',
        DocumentTypes::PURCHASE_BILL => 'purchase',
        DocumentTypes::PURCHASE_RETURN => 'purchase_return',
        DocumentTypes::CUSTOMER_RECEIPT => 'receipt',
        DocumentTypes::STOCK_ADJUSTMENT => 'adjustment',
        DocumentTypes::STOCK_TRANSFER => 'transfer',
    ];

    /** @var array<int, array{start:[int,int], series:array<string,array>}> */
    private array $cache = [];

    /** @return array{start:[int,int], series:array<string,array{prefix:string,padding:int,pad_zeros:bool,start:int}>} */
    public function for(int $storeId): array
    {
        if (!array_key_exists($storeId, $this->cache)) {
            $raw = CompanySetting::where('store_id', $storeId)->where('key', 'numbering')->value('value');
            $legacy = CompanySetting::where('store_id', $storeId)->where('key', 'sequences')->value('value');
            $this->cache[$storeId] = $this->normalize(is_array($raw) ? $raw : [], is_array($legacy) ? $legacy : []);
        }

        return $this->cache[$storeId];
    }

    /** @return array{prefix:string,padding:int,pad_zeros:bool,suffix:string,start:int} */
    public function series(int $storeId, string $docType): array
    {
        $docType = DocumentTypes::normalize($docType) ?? $docType;
        $all = $this->for($storeId);

        return $all['series'][$docType] ?? [
            'prefix' => DocumentTypes::defaultPrefixTemplate($docType),
            'padding' => (int) config('numbering.default_padding', 6),
            'pad_zeros' => true,
            'suffix' => '',
            'start' => 1,
        ];
    }

    /** @return array{0:int,1:int} month and day the financial year starts */
    public function financialYearStart(int $storeId): array
    {
        return $this->for($storeId)['start'];
    }

    public function renderedPrefix(int $storeId, string $docType, string $financialYear): string
    {
        $template = $this->series($storeId, $docType)['prefix'];

        return (new NumberFormatter())->renderPrefix($template, $financialYear);
    }

    private function normalize(array $raw, array $legacy): array
    {
        $start = $this->parseStart($raw['financial_year_start'] ?? config('numbering.financial_year_start', '04-01'));
        $rawSeries = is_array($raw['series'] ?? null) ? $raw['series'] : [];
        $legacyRules = is_array($legacy['numbering'] ?? null) ? $legacy['numbering'] : [];

        $series = [];

        foreach (DocumentTypes::ALL as $type) {
            $given = is_array($rawSeries[$type] ?? null) ? $rawSeries[$type] : [];

            $prefix = isset($given['prefix']) && trim((string) $given['prefix']) !== ''
                ? trim((string) $given['prefix'])
                : $this->legacyPrefix($legacy, $type);

            $rule = is_array($legacyRules[self::LEGACY_RULE_KEYS[$type] ?? ''] ?? null)
                ? $legacyRules[self::LEGACY_RULE_KEYS[$type] ?? '']
                : [];

            $padding = $given['padding'] ?? $rule['width'] ?? $rule['serial_width'] ?? null;
            $padZeros = $given['pad_zeros'] ?? $rule['padZeros'] ?? $rule['pad'] ?? $rule['pad_zeros'] ?? null;
            $startNumber = $given['start'] ?? 1;
            $suffix = $given['suffix'] ?? $rule['suffix'] ?? $rule['serial_suffix'] ?? '';

            $series[$type] = [
                'prefix' => $prefix ?: DocumentTypes::defaultPrefixTemplate($type),
                'padding' => is_numeric($padding) && (int) $padding > 0 ? (int) $padding : (int) config('numbering.default_padding', 6),
                'pad_zeros' => $padZeros === null ? true : filter_var($padZeros, FILTER_VALIDATE_BOOLEAN),
                'suffix' => is_scalar($suffix) ? trim((string) $suffix) : '',
                'start' => is_numeric($startNumber) && (int) $startNumber > 0 ? (int) $startNumber : 1,
            ];
        }

        return ['start' => $start, 'series' => $series];
    }

    private function legacyPrefix(array $legacy, string $type): ?string
    {
        foreach (self::LEGACY_PREFIX_KEYS[$type] ?? [] as $key) {
            $value = $legacy[$key] ?? null;

            if (is_string($value) && trim($value) !== '') {
                return rtrim(trim($value), '-/') . '/{FY}/';
            }
        }

        return null;
    }

    /** @return array{0:int,1:int} */
    private function parseStart(mixed $value): array
    {
        if (is_array($value) && isset($value['month'], $value['day'])) {
            $month = (int) $value['month'];
            $day = (int) $value['day'];

            if ($month >= 1 && $month <= 12 && $day >= 1 && $day <= 31) {
                return [$month, $day];
            }
        }

        if (is_string($value) && preg_match('#^(\d{1,2})[-/](\d{1,2})$#', trim($value), $m)) {
            $month = (int) $m[1];
            $day = (int) $m[2];

            if ($month >= 1 && $month <= 12 && $day >= 1 && $day <= 31) {
                return [$month, $day];
            }
        }

        return [4, 1];
    }
}
