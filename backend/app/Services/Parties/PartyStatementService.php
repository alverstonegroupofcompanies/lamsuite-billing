<?php

namespace App\Services\Parties;

use App\Models\Party;
use App\Services\TillReports\CustomerLedgerReport;
use App\Services\TillReports\SupplierLedgerReport;

/**
 * One party's statement, as the store keeps it.
 *
 * The counter's reports already work out what a party owes — the bills, what was taken on each bill
 * that no filed receipt explains, the receipts, and the notes given back — and fold everything before
 * the window into a running balance. A ledger screen wants that same book with no window, starting at
 * the balance the party was opened with, so it asks these reports for the whole history rather than
 * keeping a second set of rules on the till.
 */
class PartyStatementService
{
    /** The statement has no window; a post-dated document still belongs on it. */
    private const FROM = '1970-01-01';
    private const TO = '2999-12-31';

    /** How the report's voucher types read on a printed statement. */
    private const LABELS = [
        'INVOICE' => 'Invoice',
        'CREDIT NOTE' => 'Credit Note',
        'PURCHASE' => 'Purchase Bill',
        'DEBIT NOTE' => 'Debit Note',
        'PAYMENT' => 'Payment',
    ];

    /**
     * @return array{opening_balance: float, closing_balance: float, rows: list<array<string, mixed>>}
     */
    public function statement(Party $party): array
    {
        $isSupplier = $party->type === 'supplier';

        $report = $isSupplier ? new SupplierLedgerReport() : new CustomerLedgerReport();
        $result = $report->run((int) $party->store_id, [
            'from' => self::FROM,
            'to' => self::TO,
            'q' => null,
            'sort' => 'entry_date',
            'dir' => 'asc',
            'page' => 1,
            // The whole book in one read: paging would re-run every query below it.
            'page_size' => PHP_INT_MAX,
        ], [$isSupplier ? 'supplier_id' : 'customer_id' => $party->id]);

        $opening = round((float) $party->opening_balance, 2);
        $rows = [];
        foreach ($result['rows'] as $row) {
            $type = (string) $row['voucher_type'];
            $rows[] = [
                'date' => (string) $row['entry_date'],
                'type' => self::LABELS[$type] ?? $type,
                'doc_number' => (string) $row['voucher_no'],
                'debit' => round((float) $row['debit_amount'], 2),
                'credit' => round((float) $row['credit_amount'], 2),
                // The report's balance runs from the documents alone; the statement runs from the
                // balance the party was opened with.
                'running_balance' => round((float) $row['running_balance'] + $opening, 2),
            ];
        }

        $last = $rows === [] ? null : $rows[count($rows) - 1];

        return [
            'opening_balance' => $opening,
            'closing_balance' => $last === null ? $opening : (float) $last['running_balance'],
            'rows' => $rows,
        ];
    }
}
