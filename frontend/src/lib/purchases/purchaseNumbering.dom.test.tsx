import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PurchaseEntryForm } from "../../components/purchases/PurchaseEntryForm";
import { sqliteStorage, getMockDatabase } from "../db/sqliteStorage";
import { resetMockHandlers } from "../ipc/ipcBridge";
import { supplierLedgerService } from "./supplierLedgerService";
import { purchaseLine, purchaseServer } from "../../test/purchaseServer";
import { withMasters } from "../../test/mastersFixture";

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

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("says the number is assigned on save instead of previewing one", async () => {
    render(<PurchaseEntryForm onClose={() => {}} onSuccess={() => {}} />);

    const entryInput = (await screen.findByLabelText("Inward Entry No")) as HTMLInputElement;

    await waitFor(() => {
      expect(entryInput.value).toBe("Assigned on save");
    });
    expect(entryInput.readOnly).toBe(true);
  });

  it("shows the number the store filed when a posted bill is opened", async () => {
    // T3.4: an opened bill is read from the store, so the number on the entry line is the store's —
    // a bill filed at another counter opens with its figures too.
    const store = purchaseServer({
      parties: [{ id: 4, external_id: "sup_1", name: "Test Supplier" }],
      purchases: [
        {
          external_id: "pb_filed",
          supplier_id: 4,
          supplier_name: "Test Supplier",
          supplier_invoice_no: "V-500",
          invoice_number: "V-500",
          document_number: "PUR/2026-27/0009",
          invoice_date: "2026-12-04",
          subtotal: 100,
          tax_total: 0,
          grand_total: 100,
          items: [
            purchaseLine({
              product_id: 12,
              product_name: "Test Item",
              batch_no: "B1",
              pack_qty: 1,
              units_per_pack: 1,
              purchase_rate: 100,
              gst_percent: 0,
              taxable_amount: 100,
              total_amount: 100,
            }),
          ],
        },
      ],
      otherwise: withMasters(
        vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as unknown as typeof fetch)
      ),
    });
    store.install();

    render(<PurchaseEntryForm onClose={() => {}} onSuccess={() => {}} editPurchaseId="pb_filed" />);

    const entryInput = (await screen.findByLabelText("Inward Entry No")) as HTMLInputElement;

    await waitFor(() => {
      expect(entryInput.value).toBe("PUR/2026-27/0009");
    });
    expect(entryInput.readOnly).toBe(true);
    expect(store.sent("GET", "/api/purchases/pb_filed")).toHaveLength(1);
    // The device never had this bill; nothing about it was kept here.
    expect(await sqliteStorage.findById("purchase_documents", "pb_filed")).toBeNull();
  });
});
