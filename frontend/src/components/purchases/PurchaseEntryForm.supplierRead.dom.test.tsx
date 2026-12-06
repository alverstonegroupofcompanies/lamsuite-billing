import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PurchaseEntryForm } from "./PurchaseEntryForm";
import type { PurchaseLineItemInput } from "../../lib/purchases/purchaseService";

/**
 * T3.4 / ONL-001 — a supplier read that fails must not fail the bill with it.
 *
 * The converted-order path used to take the whole initial load into its catch when the store refused
 * the party directory, so the lines came up on an unaddressed bill with nothing said about why the
 * supplier was missing.
 */

const LINE: PurchaseLineItemInput = {
  product_id: "prod_a",
  product_name: "Committed Tablet A",
  hsn_code: "30049090",
  batch_no: "TA-1",
  expiry_date: "2030-12-31",
  pack_qty: 10,
  loose_qty: 0,
  units_per_pack: 1,
  purchase_rate: 100,
  gst_percent: 12,
};

const mocks = vi.hoisted(() => ({ getAllSuppliers: vi.fn() }));

vi.mock("../../lib/purchases/supplierLedgerService", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/purchases/supplierLedgerService")>();
  return { ...real, supplierLedgerService: { ...real.supplierLedgerService, getAllSuppliers: mocks.getAllSuppliers } };
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("PurchaseEntryForm — a refused supplier book is said", () => {
  it("keeps the order's lines on the bill and names the failed read", async () => {
    mocks.getAllSuppliers.mockRejectedValue(new Error("The store is not answering."));

    render(
      <PurchaseEntryForm
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        initialPoData={{ po_id: "po_1", supplier_id: "101", supplier_name: "MedLife Distributors", lines: [LINE] }}
      />
    );

    // The refusal is shown rather than swallowed with the rest of the initial load.
    await waitFor(() => expect(screen.getByText(/not answering/i)).toBeInTheDocument());
    // The lines the order carried are still on the bill being built.
    expect(screen.getByText("Committed Tablet A")).toBeInTheDocument();
  });

  it("says when the order's supplier is not in the store's book", async () => {
    mocks.getAllSuppliers.mockResolvedValue([{ id: "102", name: "Zenith Agencies", is_active: true }]);

    render(
      <PurchaseEntryForm
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        initialPoData={{ po_id: "po_1", supplier_id: "101", supplier_name: "MedLife Distributors", lines: [LINE] }}
      />
    );

    await waitFor(() =>
      expect(screen.getByText(/supplier on that order is not in the store/i)).toBeInTheDocument()
    );
  });
});
