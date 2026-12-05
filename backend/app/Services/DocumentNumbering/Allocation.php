<?php

namespace App\Services\DocumentNumbering;

/** The number reserved for one document, before or after the row is attached. */
final class Allocation
{
    public function __construct(
        public readonly int $storeId,
        public readonly string $docType,
        public readonly string $financialYear,
        public readonly int $serial,
        public readonly string $number,
        public readonly string $documentDate,
        public readonly bool $backdated,
    ) {
    }

    public function toArray(): array
    {
        return [
            'store_id' => $this->storeId,
            'doc_type' => $this->docType,
            'financial_year' => $this->financialYear,
            'serial' => $this->serial,
            'number' => $this->number,
            'document_date' => $this->documentDate,
            'backdated' => $this->backdated,
        ];
    }
}
