import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { hasSave, scanTree } from "./enterCoverage";

/**
 * Fields Enter does not walk through, or forms with no Save button to end on,
 * as [fields outside a scope, scopes without Save] per file. These are search
 * and filter bars, grids with their own keys, shared controls (scoped by their
 * caller) and buttons that live in another component or must not be a default
 * (delete, disconnect). A new form should not add to this list: wrap it in a
 * <form>, or mark it data-enter-scope and its button data-enter-primary.
 */
const KNOWN: Record<string, [number, number]> = {
  "admin-panel/src/components/reports/Gstr9Panel.tsx": [1, 0],
  "admin-panel/src/components/transactions/AllocationPicker.tsx": [1, 0],
  "admin-panel/src/components/transactions/PurchaseChargesPanel.tsx": [0, 1],
  "admin-panel/src/pages/AccountingExportsPage.tsx": [3, 0],
  "admin-panel/src/pages/AuditLogsPage.tsx": [5, 0],
  "admin-panel/src/pages/CompliancePage.tsx": [4, 5],
  "admin-panel/src/pages/CountersPage.tsx": [1, 1],
  "admin-panel/src/pages/CreditControlPage.tsx": [0, 1],
  "admin-panel/src/pages/DayClosePage.tsx": [1, 0],
  "admin-panel/src/pages/DevicesPage.tsx": [2, 0],
  "admin-panel/src/pages/GiftCardsPage.tsx": [1, 1],
  "admin-panel/src/pages/InventoryPage.tsx": [3, 0],
  "admin-panel/src/pages/LoyaltyPage.tsx": [2, 0],
  "admin-panel/src/pages/MastersPage.tsx": [2, 1],
  "admin-panel/src/pages/PortalAccessPage.tsx": [1, 0],
  "admin-panel/src/pages/PortalPage.tsx": [3, 0],
  "admin-panel/src/pages/ReportsPage.tsx": [3, 0],
  "admin-panel/src/pages/SalesOrdersPage.tsx": [1, 1],
  "admin-panel/src/pages/SalespeoplePage.tsx": [1, 0],
  "admin-panel/src/pages/SettingsPage.tsx": [1, 1],
  "admin-panel/src/pages/SettlementsPage.tsx": [0, 1],
  "admin-panel/src/pages/StoresPage.tsx": [2, 0],
  "admin-panel/src/pages/TradingDocumentsPage.tsx": [8, 0],
  "admin-panel/src/pages/TradingLinksPage.tsx": [2, 0],
  "admin-panel/src/pages/TradingMappingsPage.tsx": [2, 0],
  "admin-panel/src/pages/TransactionsPage.tsx": [2, 0],
  "admin-panel/src/pages/UsersPage.tsx": [3, 0],
  "frontend/src/components/BarcodeNotFoundModal.tsx": [0, 1],
  "frontend/src/components/BatchCombobox.tsx": [1, 0],
  "frontend/src/components/BatchProductFilter.tsx": [1, 0],
  "frontend/src/components/CommandPalette.tsx": [0, 1],
  "frontend/src/components/CustomerCombobox.tsx": [1, 0],
  "frontend/src/components/InlineCell.tsx": [1, 0],
  "frontend/src/components/PosGridRow.tsx": [1, 0],
  // Amount boxes with their own keys: Enter saves the bill.
  "frontend/src/components/PosPaymentBar.tsx": [1, 0],
  "frontend/src/components/SalesOrderRecallModal.tsx": [0, 1],
  "frontend/src/components/SalespersonCombobox.tsx": [1, 0],
  "frontend/src/components/SmartQtyInput.tsx": [4, 0],
  "frontend/src/components/StockAdjustmentDocumentModal.tsx": [2, 0],
  "frontend/src/components/TearOffLengthInput.tsx": [1, 0],
  "frontend/src/components/UnitAutocompleteInput.tsx": [1, 0],
  "frontend/src/components/devices/LoggedInDevicesTable.tsx": [3, 0],
  "frontend/src/components/pos/ProductPickerModal.tsx": [0, 1],
  "frontend/src/components/purchases/PurchaseChargesModal.tsx": [4, 0],
  "frontend/src/components/purchases/PurchaseDetailsDrawer.tsx": [0, 1],
  "frontend/src/components/purchases/PurchaseGridRow.tsx": [26, 0],
  "frontend/src/components/purchases/SupplierCombobox.tsx": [1, 0],
  "frontend/src/components/settings/DocumentSequencesTab.tsx": [0, 1],
  "frontend/src/components/settings/SoftwareUpdatesTab.tsx": [1, 0],
  "frontend/src/components/settings/StaffManagementPanel.tsx": [1, 0],
  "frontend/src/components/ui/DatePicker.tsx": [1, 0],
  "frontend/src/components/ui/GstSelect.tsx": [1, 0],
  "frontend/src/components/ui/Input.tsx": [4, 0],
  "frontend/src/components/ui/Select.tsx": [1, 0],
  "frontend/src/dev/UiGallery.tsx": [0, 1],
  "frontend/src/lib/data-exchange/ui/EditablePreviewGrid.tsx": [2, 0],
  "frontend/src/lib/data-exchange/ui/ExportDialogModal.tsx": [0, 1],
  "frontend/src/lib/data-exchange/ui/ImportWizardModal.tsx": [0, 1],
  "frontend/src/lib/data-exchange/ui/SalesSheetImportModal.tsx": [4, 1],
  "frontend/src/pages/BillsPage.tsx": [3, 0],
  "frontend/src/pages/CustomerDebitNotePage.tsx": [2, 0],
  "frontend/src/pages/DashboardPage.tsx": [3, 0],
  "frontend/src/pages/DataMigrationPage.tsx": [1, 0],
  "frontend/src/pages/ExpensesPage.tsx": [3, 0],
  "frontend/src/pages/InterStoreTransferPage.tsx": [0, 1],
  "frontend/src/pages/MastersPage.tsx": [1, 2],
  "frontend/src/pages/PosBillingPage.tsx": [4, 1],
  "frontend/src/pages/PurchaseReturnPage.tsx": [2, 0],
  "frontend/src/pages/PurchasesPage.tsx": [4, 0],
  "frontend/src/pages/SalesReturnPage.tsx": [2, 0],
  "frontend/src/pages/StoreGatewayPage.tsx": [0, 1],
  "frontend/src/reports/components/ReportFilterBar.tsx": [4, 0],
  "frontend/src/reports/components/ReportTableGrid.tsx": [1, 0],
  "frontend/src/reports/components/ReportViewContainer.tsx": [1, 0],
  "frontend/src/reports/components/ReportsHub.tsx": [1, 0],
};

describe("Enter traversal coverage", () => {
  it("has no new form that Enter cannot walk", () => {
    const root = resolve(process.cwd(), "..");
    const added: string[] = [];
    for (const app of ["frontend", "admin-panel"]) {
      for (const file of scanTree(resolve(root, app, "src"), root)) {
        const open = file.scopes.filter((s) => s.fields > 0 && !hasSave(s));
        const [loose, noSave] = KNOWN[file.file] ?? [0, 0];
        if (file.loose.length > loose) added.push(`${file.file}: fields outside a scope at lines ${file.loose.join(", ")}`);
        if (open.length > noSave) added.push(`${file.file}: no Save button for the scope at lines ${open.map((s) => s.line).join(", ")}`);
      }
    }
    expect(added).toEqual([]);
  });
});
