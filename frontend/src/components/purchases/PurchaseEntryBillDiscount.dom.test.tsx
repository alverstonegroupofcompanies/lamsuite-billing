import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PurchaseEntryForm } from "./PurchaseEntryForm";
import { sqliteStorage, getMockDatabase } from "../../lib/db/sqliteStorage";
import { resetMockHandlers } from "../../lib/ipc/ipcBridge";

vi.mock("../../lib/purchases/supplierLedgerService", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/purchases/supplierLedgerService")>();
  return {
    ...real,
    supplierLedgerService: {
      ...real.supplierLedgerService,
      getAllSuppliers: async () => [{ id: "sup_qa", name: "QA Pharma", is_active: true }],
    },
  };
});

describe("PurchaseEntryForm overall bill discount area", () => {
  beforeEach(() => {
    resetMockHandlers();
    sqliteStorage.registerMockIpcHandlers();
    getMockDatabase().reset();
    window.localStorage.clear();
  });

  it("renders '+ Bill Disc' button in totals bar and updates to 'Bill Disc: -₹...' after applying discount", async () => {
    render(
      <PurchaseEntryForm
        onClose={() => {}}
        onSuccess={() => {}}
        initialPoData={{
          po_id: "po_1",
          supplier_id: "sup_qa",
          supplier_name: "QA Pharma",
          lines: [
            {
              product_id: "prod_1",
              product_name: "Test Item",
              hsn_code: "30049099",
              batch_no: "B1",
              expiry_date: "2030-12-31",
              pack_qty: 1,
              loose_qty: 0,
              units_per_pack: 1,
              purchase_rate: 100,
              selling_rate: 120,
              discount_type: "percent",
              discount_percent: 0,
              discount_amount: 0,
              gst_percent: 0,
              mrp: 120,
            },
          ],
        }}
      />,
    );

    const addDiscBtn = await screen.findByRole("button", { name: /\+ Bill Disc/i });
    fireEvent.click(addDiscBtn);

    const discountInput = await screen.findByPlaceholderText(/e\.g\. 50 or 100/i);
    fireEvent.change(discountInput, { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: /Apply Discount/i }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Bill Disc: -₹10\.00/i })).toBeTruthy();
    });
  });
});
