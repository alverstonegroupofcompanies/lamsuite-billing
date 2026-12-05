<?php

namespace Tests\Unit\Numbering;

use App\Services\DocumentNumbering\DocumentTypes;
use App\Services\DocumentNumbering\NumberFormatter;
use Tests\TestCase;

/**
 * Q12 (CR 2026-12-05) / DOC-001: the document types that carry a number and
 * the default prefix each one prints, e.g. INV/2627/000123.
 */
class DocumentTypeDefaultsTest extends TestCase
{
    public function test_every_numbered_document_has_its_default_tail(): void
    {
        $this->assertSame([
            DocumentTypes::SALES_INVOICE => 'INV',
            DocumentTypes::SALES_RETURN => 'SRN',
            DocumentTypes::PURCHASE_BILL => 'PUR',
            DocumentTypes::PURCHASE_RETURN => 'PRN',
            DocumentTypes::QUOTATION => 'QUO',
            DocumentTypes::PURCHASE_ORDER => 'PO',
            DocumentTypes::PURCHASE_REQUISITION => 'PRQ',
            DocumentTypes::CUSTOMER_RECEIPT => 'RCT',
            DocumentTypes::SUPPLIER_PAYMENT => 'PAY',
            DocumentTypes::STOCK_ADJUSTMENT => 'ADJ',
            DocumentTypes::STOCK_TRANSFER => 'TRF',
            DocumentTypes::EXPENSE => 'EXP',
        ], DocumentTypes::TAILS);

        $this->assertSame(array_keys(DocumentTypes::TAILS), DocumentTypes::ALL);
    }

    public function test_default_prefixes_use_the_compact_year(): void
    {
        $formatter = new NumberFormatter();

        foreach (DocumentTypes::ALL as $type) {
            $prefix = $formatter->renderPrefix(DocumentTypes::defaultPrefixTemplate($type), '2026-27');
            $this->assertSame(DocumentTypes::TAILS[$type] . '/2627/', $prefix);
            $formatter->assertLength($formatter->render($prefix, 999999, 6, true));
        }
    }

    public function test_new_aliases_resolve(): void
    {
        // A customer's debit note is their document with their number, like a
        // supplier's bill: it is registered, never numbered by the store.
        $this->assertNull(DocumentTypes::normalize('customer_debit_note'));
        $this->assertSame(DocumentTypes::PURCHASE_REQUISITION, DocumentTypes::normalize('order'));
        $this->assertSame(DocumentTypes::PURCHASE_REQUISITION, DocumentTypes::normalize('pr'));
        $this->assertSame(DocumentTypes::PURCHASE_ORDER, DocumentTypes::normalize('purchase_order'));
        $this->assertSame(DocumentTypes::PURCHASE_ORDER, DocumentTypes::normalize('po'));
        $this->assertSame(DocumentTypes::EXPENSE, DocumentTypes::normalize('expense'));
        $this->assertSame(DocumentTypes::SALES_RETURN, DocumentTypes::normalize('credit_note'));
        $this->assertSame(DocumentTypes::PURCHASE_RETURN, DocumentTypes::normalize('debit_note'));
    }

    public function test_the_default_padding_is_six(): void
    {
        $this->assertSame(6, (int) config('numbering.default_padding'));
    }
}
