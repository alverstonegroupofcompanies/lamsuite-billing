<?php

namespace App\Services\TillReports;

use App\Services\Gst\GstWorkingPaperService;

/**
 * Output tax against input tax per GST rate (till row: GstSlabRow), built from
 * the server's GSTR-3B working paper so the counter and the panel agree.
 */
class GstSlabReport extends ArrayTillReport
{
    public function key(): string { return 'gst-slab-report'; }

    public function defaultSort(): array { return ['tax_rate', 'asc']; }

    protected function sortKeys(): array { return ['tax_rate', 'outward_taxable', 'inward_taxable', 'net_tax_payable']; }

    protected function sums(): array
    {
        return ['outward_taxable', 'total_output_tax', 'inward_taxable', 'total_input_tax', 'net_tax_payable'];
    }

    protected function rows(int $storeId, array $window, array $filters): array
    {
        $paper = app(GstWorkingPaperService::class)->gstr3b([$storeId], $window['from'], $window['to']);
        $slabs = [];

        foreach ([['outward', $paper['outward']['rate_wise'] ?? []], ['inward', $paper['itc']['rate_wise'] ?? []]] as [$side, $rows]) {
            foreach ($rows as $row) {
                $rate = $row['rate'] === null ? -1.0 : (float) $row['rate'];
                $slabs[(string) $rate] ??= $this->blank($rate, $row['rate_label'] ?? null);
                $slabs[(string) $rate]["{$side}_taxable"] += (float) $row['taxable_value'];
                $slabs[(string) $rate]["{$side}_cgst"] += (float) $row['cgst_amount'];
                $slabs[(string) $rate]["{$side}_sgst"] += (float) $row['sgst_amount'];
                $slabs[(string) $rate]["{$side}_igst"] += (float) $row['igst_amount'];
            }
        }

        return array_values(array_map(function (array $s) {
            $s['total_output_tax'] = $s['outward_cgst'] + $s['outward_sgst'] + $s['outward_igst'];
            $s['total_input_tax'] = $s['inward_cgst'] + $s['inward_sgst'] + $s['inward_igst'];
            $s['net_tax_payable'] = $s['total_output_tax'] - $s['total_input_tax'];

            return array_map(fn ($v) => is_float($v) ? round($v, 2) : $v, $s);
        }, $slabs));
    }

    private function blank(float $rate, ?string $label): array
    {
        return [
            'rate_label' => $label ?? ($rate < 0 ? 'Header only' : ($rate == 0 ? '0% (Exempt)' : rtrim(rtrim(number_format($rate, 2), '0'), '.') . '%')),
            'tax_rate' => $rate < 0 ? 0.0 : $rate,
            'outward_taxable' => 0.0, 'outward_cgst' => 0.0, 'outward_sgst' => 0.0, 'outward_igst' => 0.0, 'total_output_tax' => 0.0,
            'inward_taxable' => 0.0, 'inward_cgst' => 0.0, 'inward_sgst' => 0.0, 'inward_igst' => 0.0, 'total_input_tax' => 0.0,
            'net_tax_payable' => 0.0,
        ];
    }
}
