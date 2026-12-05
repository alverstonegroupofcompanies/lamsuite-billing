import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PurchaseEntryForm } from "../../components/purchases/PurchaseEntryForm";
import { sqliteStorage, getMockDatabase } from "../db/sqliteStorage";
import { resetMockHandlers } from "../ipc/ipcBridge";
import { supplierLedgerService } from "./supplierLedgerService";

/**
 * DOC-001: the inward number is the server's, drawn when the bill commits. The screen
 * shows that number and never lets an operator type one — a hand-filed number would
 * either duplicate a filed bill or leave a gap in the store's series.
 */
describe("Purchase inward numbering at the till", () => {
  beforeEach(async () => {
    resetMockHandlers();
    sqliteStorage.registerMockIpcHandlers();
    getMockDatabase().reset();
    window.localStorage.clear();
    vi.spyOn(supplierLedgerService, "getAllSuppliers").mockResolvedValue([
      { id: "sup_1", name: "Test Supplier", is_active: true } as any,
    ]);
  });

  it("says the number is assigned on save instead of previewing one", async () => {
    render(<PurchaseEntryForm onClose={() => {}} onSuccess={() => {}} />);

    const entryInput = (await screen.findByLabelText("Inward Entry No")) as HTMLInputElement;

    await waitFor(() => {
      expect(entryInput.value).toBe("Assigned on save");
    });
    expect(entryInput.readOnly).toBe(true);
  });

  it("shows the number the server filed when a posted bill is opened", async () => {
    await sqliteStorage.insertRecord("purchase_documents", "pb_filed", {
      id: "pb_filed",
      external_id: "pb_filed",
      purchase_number: "PUR/2026-27/0009",
      module_key: "purchase",
      supplier_id: "sup_1",
      supplier_name: "Test Supplier",
      supplier_invoice_no: "V-500",
      purchase_date: "2026-12-04",
      subtotal: 100,
      tax_total: 0,
      grand_total: 100,
      status: "received",
      sync_state: "synced",
    });

    render(<PurchaseEntryForm onClose={() => {}} onSuccess={() => {}} editPurchaseId="pb_filed" />);

    const entryInput = (await screen.findByLabelText("Inward Entry No")) as HTMLInputElement;

    await waitFor(() => {
      expect(entryInput.value).toBe("PUR/2026-27/0009");
    });
    expect(entryInput.readOnly).toBe(true);
  });
});
