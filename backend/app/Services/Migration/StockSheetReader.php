<?php

namespace App\Services\Migration;

use RuntimeException;
use ZipArchive;

/**
 * Turns a batch-wise stock sheet (.xlsx, one row per batch) taken from another billing
 * system into a migration bundle, so it goes through the same pre-check, dry run and
 * rollback as any other source. Columns are found by their header, in any order.
 *
 * Quantities are read from Strips + Loose + Pack Size, never from a decimal stock figure:
 * Marg prints "2.11" for 2 strips and 11 tablets. Stock is held in base units (tablets), so
 * that row is 41 in a pack of 15; prices stay per pack.
 */
class StockSheetReader
{
    public const BUNDLE_KIND = 'stock_sheet';

    private const REQUIRED = ['product name', 'strips', 'loose', 'pack size', 'gst %', 'm.r.p.'];

    /** @return array{bundle: array<string,mixed>, issues: list<array{row:int, product:string, message:string}>} */
    public function read(string $path): array
    {
        $rows = $this->rows($path);
        $header = array_shift($rows) ?? [];

        $columns = [];
        foreach ($header as $index => $title) {
            $columns[$this->headerKey($title)] = $index;
        }

        $missing = array_diff(self::REQUIRED, array_keys($columns));
        if ($missing !== []) {
            throw new RuntimeException('The sheet is missing these columns: '.implode(', ', $missing).'.');
        }

        $products = $batches = $brands = $suppliers = $issues = [];

        // One item has one pack size, so a row that leaves it blank takes it from its siblings.
        // A row with loose units and no stated pack takes the count at the end of its name, and
        // that has to hold for the item's other batches too.
        $packs = $fromName = $derived = [];
        foreach ($rows as $row) {
            $name = mb_strtolower(preg_replace('/\s+/u', ' ', trim((string) ($row[$columns['product name']] ?? ''))));
            $packs[$name] = max($packs[$name] ?? 0, (int) ($row[$columns['pack size']] ?? 0));
            $loose = abs((float) ($row[$columns['loose']] ?? 0));
            if ($loose > 0 && preg_match('/\s(\d+)$/', $name, $m) && (int) $m[1] > $loose) {
                $fromName[$name] = max($fromName[$name] ?? 0, (int) $m[1]);
            }
        }
        foreach ($fromName as $name => $pack) {
            if ($packs[$name] <= 1) {
                $packs[$name] = $pack;
                $derived[$name] = true;
            }
        }

        foreach ($rows as $number => $row) {
            $get = static function (string ...$names) use ($row, $columns): string {
                foreach ($names as $name) {
                    if (isset($columns[$name]) && ($value = trim((string) ($row[$columns[$name]] ?? ''))) !== '') {
                        return $value;
                    }
                }

                return '';
            };

            $name = preg_replace('/\s+/u', ' ', $get('product name'));
            // Marg repeats a second header line holding only the scheme sub-titles.
            if ($name === '') {
                continue;
            }

            $note = function (string $message) use (&$issues, $number, $name): void {
                $issues[] = ['row' => $number, 'product' => $name, 'message' => $message];
            };

            $key = 'sheet:'.md5(mb_strtolower($name));
            $loose = (float) $get('loose');
            $pack = (int) $get('pack size') ?: ($packs[mb_strtolower($name)] ?? 0);
            if (isset($derived[mb_strtolower($name)]) && $loose != 0.0) {
                $note("Pack size was blank; {$pack} taken from the end of the name.");
            }
            $strips = (float) $get('strips');

            if ($loose != 0.0 && $pack <= 1) {
                $note("Loose quantity {$loose} not imported: the pack size is blank.");
                $loose = 0.0;
            }
            $pack = max(1, $pack);

            $quantity = round($strips * $pack + $loose, 3);
            if ($quantity < 0) {
                $note("Stock is negative ({$quantity}); imported as 0.");
                $quantity = 0.0;
            }

            $mrp = (float) $get('m.r.p.');
            $selling = (float) $get('sales price') ?: $mrp;
            if ($mrp <= 0) {
                $note('MRP is zero.');
            }
            if (($check = $get('qty check')) !== '') {
                $note($check);
            }

            $expiry = $this->date($get('exp', 'expiry date'));
            if ($expiry === null) {
                $note('No expiry date.');
            }

            $company = $get('company');
            $brandId = null;
            if ($company !== '' && ! preg_match('/^Z{3,}/i', $company)) {
                $brandId = 'brand:'.md5(mb_strtolower($company));
                $brands[$brandId] = ['id' => $brandId, 'name' => $company];
            }
            if (($supplier = $get('supplier')) !== '') {
                $supplierId = 'supplier:'.md5(mb_strtolower($supplier));
                $suppliers[$supplierId] = ['id' => $supplierId, 'name' => $supplier];
            }

            $barcode = $get('barcode');
            $products[$key] = [
                'id' => $key,
                'name' => $name,
                // The till will not save an edit to a product without a barcode.
                'barcode' => $barcode !== '' ? $barcode : ($products[$key]['barcode'] ?? 'SH'.strtoupper(substr(md5($key), 0, 10))),
                'hsn_sac_code' => $get('hsn') ?: null,
                'gst_percent' => (float) $get('gst %'),
                'units_per_pack' => max($pack, $products[$key]['units_per_pack'] ?? 1),
                'mrp' => max($mrp, (float) ($products[$key]['mrp'] ?? 0)),
                'sel_rate' => max($selling, (float) ($products[$key]['sel_rate'] ?? 0)),
                'rack_location' => $get('rack no.') ?: null,
                'brand_external_id' => $brandId,
                'reorder_level' => 0,
            ];

            $batchNo = $get('batch');
            $batchId = 'batch:'.md5(implode('|', [$key, mb_strtolower($batchNo), $expiry, $mrp]));
            if (isset($batches[$batchId])) {
                $batches[$batchId]['stock_qty'] = round($batches[$batchId]['stock_qty'] + $quantity, 3);

                continue;
            }

            $batches[$batchId] = [
                'id' => $batchId,
                'product_id' => $key,
                'batch_no' => $batchNo !== '' ? $batchNo : null,
                'expiry_date' => $expiry,
                'stock_qty' => $quantity,
                'mrp' => $mrp,
                'purchase_rate' => (float) $get('purchase price'),
                'selling_rate' => $selling,
            ];
        }

        if ($products === []) {
            throw new RuntimeException('The sheet has no product rows.');
        }

        return [
            'bundle' => [
                'bundle_kind' => self::BUNDLE_KIND,
                'brands' => array_values($brands),
                'suppliers' => array_values($suppliers),
                'products' => array_values($products),
                'product_batches' => array_values($batches),
            ],
            'issues' => $issues,
        ];
    }

    private function headerKey(string $title): string
    {
        return mb_strtolower(trim(preg_replace('/\s+/u', ' ', $title)));
    }

    private function date(string $value): ?string
    {
        if ($value === '') {
            return null;
        }
        // A cell Excel has turned into a date is a day count from 1899-12-30.
        if (is_numeric($value)) {
            return gmdate('Y-m-d', ((int) $value - 25569) * 86400);
        }
        foreach (['!d-M-y', '!d-M-Y', '!d-m-Y', '!d/m/Y', '!Y-m-d'] as $format) {
            $date = \DateTimeImmutable::createFromFormat($format, $value);
            if ($date !== false && \DateTimeImmutable::getLastErrors() === false) {
                return $date->format('Y-m-d');
            }
        }

        return null;
    }

    /**
     * The first worksheet, keyed by its row number, each row keyed by column index.
     *
     * @return array<int, array<int, string>>
     */
    private function rows(string $path): array
    {
        $zip = new ZipArchive();
        if ($zip->open($path) !== true) {
            throw new RuntimeException('That file is not an .xlsx workbook. Save it from Excel as "Excel Workbook (.xlsx)".');
        }

        try {
            $sheet = $this->xml($zip, 'xl/worksheets/sheet1.xml');
            if ($sheet === null) {
                throw new RuntimeException('The workbook has no first worksheet.');
            }

            $shared = [];
            foreach ($this->xml($zip, 'xl/sharedStrings.xml')?->si ?? [] as $item) {
                $shared[] = $this->text($item);
            }

            $rows = [];
            foreach ($sheet->sheetData->row as $row) {
                $cells = [];
                foreach ($row->c as $cell) {
                    preg_match('/^[A-Z]+/', (string) $cell['r'], $m);
                    $index = 0;
                    foreach (str_split($m[0] ?? 'A') as $letter) {
                        $index = $index * 26 + ord($letter) - 64;
                    }
                    $cells[$index - 1] = match ((string) $cell['t']) {
                        's' => $shared[(int) $cell->v] ?? '',
                        'inlineStr' => $this->text($cell->is),
                        default => (string) $cell->v,
                    };
                }
                $rows[(int) $row['r']] = $cells;
            }

            return $rows;
        } finally {
            $zip->close();
        }
    }

    private function xml(ZipArchive $zip, string $name): ?\SimpleXMLElement
    {
        $stat = $zip->statName($name);
        if ($stat === false) {
            return null;
        }
        if ($stat['size'] > 100 * 1024 * 1024) {
            throw new RuntimeException('That workbook is too large to read.');
        }
        $xml = simplexml_load_string((string) $zip->getFromName($name), \SimpleXMLElement::class, LIBXML_NONET);

        return $xml === false ? null : $xml;
    }

    /** A string item is either one <t> or a run of formatted <r><t> pieces. */
    private function text(\SimpleXMLElement $node): string
    {
        $text = (string) $node->t;
        foreach ($node->r as $run) {
            $text .= (string) $run->t;
        }

        return $text;
    }
}
