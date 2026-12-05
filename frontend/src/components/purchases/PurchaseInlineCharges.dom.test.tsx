import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PurchaseEntryForm } from "./PurchaseEntryForm";
import type { PurchaseLineItemInput } from "../../lib/purchases/purchaseService";
import { getMockDatabase, sqliteStorage } from "../../lib/db/sqliteStorage";
import { memoryCache } from "../../lib/data/memoryCache";
import { withMasters } from "../../test/mastersFixture";

/**
 * The inline "Additional Charges / Ledgers" block on a purchase bill. It edits the same charge
 * rows the Alt+F grid does, so this file proves the mouse path into that shared state: adding a
 * ledger, keying an amount or a percentage of the goods, choosing the ledger from the master,
 * and removing the row again — with the payable following the one engine pass each time.
 */

vi.mock("../../lib/purchases/supplierLedgerService", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/purchases/supplierLedgerService")>();
  return {
    ...real,
    supplierLedgerService: {
      ...real.supplierLedgerService,
      getAllSuppliers: async () => [{ id: "sup_walk", name: "Walkthrough Distributors", is_active: true }],
    },
  };
});

const LINE: PurchaseLineItemInput = {
  product_id: "prod_1",
  product_name: "Paracetamol 650mg",
  hsn_code: "30049090",
  batch_no: "BATCH-01",
  expiry_date: "2030-12-31",
  pack_qty: 10,
  loose_qty: 0,
  units_per_pack: 1,
  purchase_rate: 100,
  selling_rate: 200,
  discount_type: "percent",
  discount_percent: 0,
  discount_amount: 0,
  gst_percent: 12,
};

// One line of 10 × ₹100 at 12%: ₹1,120.00 payable with no charges, and ₹1,000.00 of goods for
// the ledger percentage to work against.
const GOODS_PAYABLE = 1120;
const GOODS_VALUE = 1000;

const rupee = (value: number) => `₹ ${value.toFixed(2)}`;

function setup() {
  render(
    <PurchaseEntryForm
      onClose={vi.fn()}
      onSuccess={vi.fn()}
      initialPoData={{
        po_id: "",
        supplier_id: "sup_walk",
        supplier_name: "Walkthrough Distributors",
        lines: [LINE],
      }}
    />
  );
}

const addLedger = () =>
  screen.getByRole("button", { name: /Add ledger/i });

const amountInput = (row = 1) => screen.getByLabelText(`Charge amount row ${row}`) as HTMLInputElement;
const percentInput = (row = 1) => screen.getByLabelText(`Charge percent row ${row}`) as HTMLInputElement;
const ledgerSelect = (row = 1) => screen.getByLabelText(`Charge ledger row ${row}`) as HTMLSelectElement;

describe("Purchase inline charges / ledgers (Tally-style)", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    getMockDatabase().reset();
    // The charge heads this screen offers are the server's; the fixture answers
    // that door from the default set a store with no heads gets seeded with.
    memoryCache.clear();
    vi.stubGlobal("fetch", withMasters(vi.fn()));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    memoryCache.clear();
  });

  it("keys a ledger amount below the items and prices it into the payable", async () => {
    setup();
    await waitFor(() => expect(screen.getAllByText(rupee(GOODS_PAYABLE)).length).toBeGreaterThan(0));

    fireEvent.click(addLedger());
    await waitFor(() => expect(ledgerSelect()).toBeInTheDocument());

    // The first expense ledger of this store presets the row: no dialog, no second pick needed.
    expect(ledgerSelect().value).toBe("FREIGHT");

    fireEvent.change(amountInput(), { target: { value: "200" } });
    await waitFor(() => expect(screen.getAllByText(rupee(GOODS_PAYABLE + 200)).length).toBeGreaterThan(0));
  });

  it("takes an optional percentage and converts it to the ledger amount", async () => {
    setup();
    await waitFor(() => expect(screen.getAllByText(rupee(GOODS_PAYABLE)).length).toBeGreaterThan(0));

    fireEvent.click(addLedger());
    await waitFor(() => expect(percentInput()).toBeInTheDocument());

    fireEvent.change(percentInput(), { target: { value: "2.5" } });
    await waitFor(() => expect(amountInput().value).toBe("25"));
    expect(screen.getAllByText(rupee(GOODS_PAYABLE + 25)).length).toBeGreaterThan(0);
  });

  it("switches the row to another expense ledger and removes it again", async () => {
    setup();
    await waitFor(() => expect(screen.getAllByText(rupee(GOODS_PAYABLE)).length).toBeGreaterThan(0));

    fireEvent.click(addLedger());
    await waitFor(() => expect(ledgerSelect()).toBeInTheDocument());

    fireEvent.change(ledgerSelect(), { target: { value: "LOADING" } });
    expect(ledgerSelect().value).toBe("LOADING");

    fireEvent.change(amountInput(), { target: { value: "75" } });
    await waitFor(() => expect(screen.getAllByText(rupee(GOODS_PAYABLE + 75)).length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: "Remove charge row 1" }));
    await waitFor(() => expect(screen.queryByLabelText("Charge ledger row 1")).not.toBeInTheDocument());
    expect(screen.getAllByText(rupee(GOODS_PAYABLE)).length).toBeGreaterThan(0);
  });

  it("keeps the goods value as the percentage base, not the charge-inclusive total", async () => {
    setup();
    await waitFor(() => expect(screen.getAllByText(rupee(GOODS_PAYABLE)).length).toBeGreaterThan(0));

    fireEvent.click(addLedger());
    await waitFor(() => expect(percentInput()).toBeInTheDocument());

    fireEvent.change(percentInput(), { target: { value: "1" } });
    await waitFor(() => expect(amountInput().value).toBe(String(GOODS_VALUE / 100)));

    // A second row takes its percentage from the same goods, never from the first row's money.
    fireEvent.click(addLedger());
    await waitFor(() => expect(percentInput(2)).toBeInTheDocument());
    fireEvent.change(percentInput(2), { target: { value: "1" } });
    await waitFor(() => expect(amountInput(2).value).toBe(String(GOODS_VALUE / 100)));
  });
});