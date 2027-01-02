<?php

namespace App\Services\TillReports;

/** T1.8: every report a counter can read from the server, by its id. */
final class TillReportRegistry
{
    /** @var array<string, class-string<TillReport>> */
    private const REPORTS = [
        'sales-register' => SalesRegisterReport::class,
        'sales-return-register' => SalesReturnRegisterReport::class,
        'cancelled-bills' => CancelledBillsReport::class,
        'customer-wise-sales' => CustomerWiseSalesReport::class,
        'item-wise-sales' => ItemWiseSalesReport::class,
        'discount-report' => DiscountReport::class,
        'purchase-register' => PurchaseRegisterReport::class,
        'purchase-return-register' => PurchaseReturnRegisterReport::class,
        'item-wise-purchase' => ItemWisePurchaseReport::class,
        'expense-register' => ExpenseRegisterReport::class,
        'supplier-ageing' => SupplierAgeingReport::class,
        'supplier-ledger' => SupplierLedgerReport::class,
        'stock-summary' => StockSummaryReport::class,
        'stock-statement' => StockStatementReport::class,
        'low-stock-reorder' => LowStockReorderReport::class,
        'near-expiry' => NearExpiryReport::class,
        'slow-dead-stock' => SlowDeadStockReport::class,
        'fast-moving-stock' => FastMovingStockReport::class,
        'stock-movement-ledger' => StockMovementLedgerReport::class,
        'gstr1-summary' => Gstr1SummaryReport::class,
        'gst-slab-report' => GstSlabReport::class,
        'gstr-3b-summary' => Gstr3bSummaryReport::class,
        'hsn-summary' => HsnSummaryReport::class,
        'tax-reconciliation' => TaxReconciliationReport::class,
        'gstr-2-itc' => Gstr2ItcReport::class,
        'gross-profit-report' => GrossProfitReport::class,
        'daily-profit-summary' => DailyProfitSummaryReport::class,
        'customer-ageing' => CustomerAgeingReport::class,
        'customer-ledger' => CustomerLedgerReport::class,
        'doctor-prescription-report' => DoctorPrescriptionReport::class,
        'patient-history' => PatientHistoryReport::class,
        'schedule-h-register' => ScheduleHRegisterReport::class,
        'daily-collection' => DailyCollectionReport::class,
    ];

    /** @return list<string> */
    public static function keys(): array
    {
        return array_keys(self::REPORTS);
    }

    public static function find(string $key): ?TillReport
    {
        $class = self::REPORTS[$key] ?? null;

        return $class ? app($class) : null;
    }
}
