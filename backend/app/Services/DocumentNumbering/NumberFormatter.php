<?php

namespace App\Services\DocumentNumbering;

use App\Exceptions\BusinessRuleException;

/**
 * DOC-005: prefix + padded serial, never truncated. The 16-character ceiling is
 * checked at allocation, the last moment before a number can be printed.
 */
class NumberFormatter
{
    public const MAX_LENGTH = 16;

    public function render(string $prefix, int $serial, int $padding, bool $padZeros): string
    {
        $digits = (string) max(0, $serial);

        if ($padZeros && $padding > 0 && strlen($digits) < $padding) {
            $digits = str_pad($digits, $padding, '0', STR_PAD_LEFT);
        }

        return $prefix . $digits;
    }

    public function assertLength(string $number): void
    {
        $length = mb_strlen($number);

        if ($length > self::MAX_LENGTH) {
            throw new BusinessRuleException(
                'NUMBER_FORMAT_EXCEEDS_LIMIT',
                "The number \"{$number}\" is {$length} characters; a tax document may have at most " . self::MAX_LENGTH . '.',
                'DOC-005',
                null,
                'numbering',
                'Shorten the prefix or the padding for this series, then issue the document again.',
                422,
                ['number' => $number, 'length' => $length, 'max' => self::MAX_LENGTH]
            );
        }
    }

    /**
     * What the settings screen shows before anything is issued.
     *
     * @return array{prefix:string,number:string,length:int,fits:bool}
     */
    public function preview(string $prefixTemplate, string $financialYear, int $padding, bool $padZeros, int $serial = 1): array
    {
        $prefix = str_replace('{FY}', $financialYear, $prefixTemplate);
        $number = $this->render($prefix, $serial, $padding, $padZeros);

        return [
            'prefix' => $prefix,
            'number' => $number,
            'length' => mb_strlen($number),
            'fits' => mb_strlen($number) <= self::MAX_LENGTH,
        ];
    }
}
