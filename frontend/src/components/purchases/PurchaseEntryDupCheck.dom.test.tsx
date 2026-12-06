import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PurchaseEntryForm } from "./PurchaseEntryForm";
import { purchaseService, type PurchaseLineItemInput } from "../../lib/purchases/purchaseService";
import { productsStore, type ProductItem } from "../../lib/masters/productsStore";
import { sqliteStorage } from "../../lib/db/sqliteStorage";

/**
 * T3.4 / ONL-001 — the duplicate guard says when it did not run.
 *
 * The vendor bill number is now checked against the store's inward register, which means the check
 * can fail outright — and a check that failed in silence reads as a bill that is not a duplicate.
 * Both answers are pinned here: the store's sentence when it has the bill, and the guard's own
 * sentence when it could not ask.
 */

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
  selling_rate: 150,
  discount_type: "percent",
  discount_percent: 0,
  discount_amount: 0,
  gst_percent: 12,
};

const TABLET: ProductItem = {
  id: "prod_a",
  name: "Committed Tablet A",
  barcode: "8909000000001",
  hsn_sac_code: "30049090",
  mrp: 150,
  sel_rate: 150,
  ptr: 100,
  gst_percent: 12,
  units_per_pack: 1,
  current_stock: 40,
  is_active: true,
} as ProductItem;

function mockCatalogue() {
  vi.spyOn(productsStore, "getAllProducts").mockResolvedValue([TABLET]);
  vi.spyOn(productsStore, "searchProducts").mockResolvedValue([TABLET]);
  vi.spyOn(productsStore, "findProductByBarcode").mockResolvedValue(null as never);
  vi.spyOn(sqliteStorage, "findAll").mockResolvedValue([]);
  vi.spyOn(purchaseService, "getLastPurchaseForItem").mockResolvedValue(null as never);
}

function setup() {
  render(
    <PurchaseEntryForm
      onClose={vi.fn()}
      onSuccess={vi.fn()}
      initialPoData={{ po_id: "", supplier_id: "sup_qa", supplier_name: "QA Pharma", lines: [LINE] }}
    />
  );
}

/** Type the vendor's bill number, which is what asks the store whether it already has this bill. */
async function keyVendorBillNo(value: string) {
  const input = screen.getByPlaceholderText("INV-001") as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
}

async function openSummary() {
  fireEvent.keyDown(document.body, { key: "F12" });
  await screen.findByText(/Post Purchase Inward Bill/);
}

describe("the duplicate guard on the vendor bill number", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockCatalogue();
  });

  it("names the bill the store already has", async () => {
    const check = vi.spyOn(purchaseService, "checkDuplicateInvoice").mockResolvedValue({
      id: "pb_other",
      purchase_number: "PB-26-27-0007",
      purchase_date: "2026-11-22",
    } as never);

    setup();
    await keyVendorBillNo("DP-900");
    await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    await openSummary();

    expect(
      screen.getByText("Invoice #DP-900 was already recorded as PB-26-27-0007 on 2026-11-22!")
    ).toBeInTheDocument();
  });

  it("asks the store once for a number being typed, not once per keystroke", async () => {
    const check = vi.spyOn(purchaseService, "checkDuplicateInvoice").mockResolvedValue(null);

    setup();
    const input = (await screen.findByPlaceholderText("INV-001")) as HTMLInputElement;

    // The bill number arrives one character at a time; each one used to be a read of the store.
    for (const value of ["D", "DP", "DP-", "DP-9", "DP-90", "DP-900"]) {
      fireEvent.change(input, { target: { value } });
    }

    await waitFor(() => expect(check).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(check.mock.calls[0][1]).toBe("DP-900");

    // The pause after the last character is the one ask; nothing follows it.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("says the guard did not run when the store could not be asked", async () => {
    const check = vi
      .spyOn(purchaseService, "checkDuplicateInvoice")
      .mockRejectedValue(new Error("The server could not be reached."));

    setup();
    await keyVendorBillNo("DP-901");
    await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    await openSummary();

    expect(
      screen.getByText(/Invoice #DP-901 could not be checked against the store: The server could not be reached\./)
    ).toBeInTheDocument();
    expect(screen.getByText(/The duplicate guard did not run\./)).toBeInTheDocument();
    expect(screen.queryByText(/already recorded as/)).not.toBeInTheDocument();
  });
});
