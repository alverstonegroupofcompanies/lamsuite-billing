<?php

namespace App\Services\DocumentNumbering;

/**
 * DOC-001: the canonical document-type set. Every alias a till, a print
 * template or an older build uses resolves to one of these names, so a series
 * is never split between two spellings.
 */
final class DocumentTypes
{
    public const SALES_INVOICE = 'sales_invoice';
    public const SALES_RETURN = 'sales_return';
    public const PURCHASE_BILL = 'purchase_bill';
    public const PURCHASE_RETURN = 'purchase_return';
    public const QUOTATION = 'quotation';
    public const PURCHASE_ORDER = 'purchase_order';
    public const PURCHASE_REQUISITION = 'purchase_requisition';
    public const CUSTOMER_RECEIPT = 'customer_receipt';
    public const SUPPLIER_PAYMENT = 'supplier_payment';
    public const STOCK_ADJUSTMENT = 'stock_adjustment';
    public const STOCK_TRANSFER = 'stock_transfer';
    public const EXPENSE = 'expense';

    public const ALL = [
        self::SALES_INVOICE,
        self::SALES_RETURN,
        self::PURCHASE_BILL,
        self::PURCHASE_RETURN,
        self::QUOTATION,
        self::PURCHASE_ORDER,
        self::PURCHASE_REQUISITION,
        self::CUSTOMER_RECEIPT,
        self::SUPPLIER_PAYMENT,
        self::STOCK_ADJUSTMENT,
        self::STOCK_TRANSFER,
        self::EXPENSE,
    ];

    /**
     * Q12 (CR 2026-12-05): default prefix tails, e.g. INV/2627/000123.
     * A customer's debit note is not here: it is the customer's document with
     * the customer's number, registered like a supplier's bill.
     */
    public const TAILS = [
        self::SALES_INVOICE => 'INV',
        self::SALES_RETURN => 'SRN',
        self::PURCHASE_BILL => 'PUR',
        self::PURCHASE_RETURN => 'PRN',
        self::QUOTATION => 'QUO',
        self::PURCHASE_ORDER => 'PO',
        self::PURCHASE_REQUISITION => 'PRQ',
        self::CUSTOMER_RECEIPT => 'RCT',
        self::SUPPLIER_PAYMENT => 'PAY',
        self::STOCK_ADJUSTMENT => 'ADJ',
        self::STOCK_TRANSFER => 'TRF',
        self::EXPENSE => 'EXP',
    ];

    /** Names the field, older builds and print templates use. */
    public const ALIASES = [
        'invoice' => self::SALES_INVOICE,
        'bill' => self::SALES_INVOICE,
        'sales' => self::SALES_INVOICE,
        'sales-invoice' => self::SALES_INVOICE,
        'return' => self::SALES_RETURN,
        'credit_note' => self::SALES_RETURN,
        'creditnote' => self::SALES_RETURN,
        'credit-note' => self::SALES_RETURN,
        'sales-return' => self::SALES_RETURN,
        'purchase' => self::PURCHASE_BILL,
        'inward' => self::PURCHASE_BILL,
        'purchase_bill' => self::PURCHASE_BILL,
        'purchase-return' => self::PURCHASE_RETURN,
        'debit_note' => self::PURCHASE_RETURN,
        'debit-note' => self::PURCHASE_RETURN,
        'estimate' => self::QUOTATION,
        'quotation_request' => self::QUOTATION,
        'receipt' => self::CUSTOMER_RECEIPT,
        'receipt_voucher' => self::CUSTOMER_RECEIPT,
        'payment' => self::CUSTOMER_RECEIPT,
        'adjustment' => self::STOCK_ADJUSTMENT,
        'stock-adjustment' => self::STOCK_ADJUSTMENT,
        'transfer' => self::STOCK_TRANSFER,
        'purchase-order' => self::PURCHASE_ORDER,
        'po' => self::PURCHASE_ORDER,
        'order' => self::PURCHASE_REQUISITION,
        'pr' => self::PURCHASE_REQUISITION,
        'requisition' => self::PURCHASE_REQUISITION,
        'expense_voucher' => self::EXPENSE,
        'stock-transfer' => self::STOCK_TRANSFER,
    ];

    public static function normalize(?string $docType): ?string
    {
        $key = strtolower(trim((string) $docType));

        if ($key === '') {
            return null;
        }

        if (in_array($key, self::ALL, true)) {
            return $key;
        }

        return self::ALIASES[$key] ?? null;
    }

    /**
     * A provisional mark an older till wrote while it was dark (`TEMP-…`,
     * `TMP_…`, `OFFLINE-…`). It is never a book number; the store series gives
     * the document its number when it is filed.
     */
    public static function isProvisional(?string $number): bool
    {
        $number = trim((string) $number);

        return $number !== '' && (bool) preg_match('/^(TEMP|TMP|OFFLINE)[-_]/i', $number);
    }

    public static function isCanonical(?string $docType): bool
    {
        return in_array($docType, self::ALL, true);
    }

    public static function defaultPrefixTemplate(string $docType): string
    {
        return (self::TAILS[$docType] ?? 'DOC') . '/{FY}/';
    }
}
