import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PosBillingPage } from "./PosBillingPage";
import { posCartService } from "../lib/billing/posCartService";
import type { ProductBatch, ProductItem } from "../lib/masters/productsStore";
import { getMockDatabase, sqliteStorage } from "../lib/db/sqliteStorage";
import { memoryCache } from "../lib/data/memoryCache";
import { withMasters } from "../test/mastersFixture";
import { resetMockHandlers } from "../lib/ipc/ipcBridge";

/**
 * EXP-02: the inline "Additional Ledgers / Income" block on the sales screen. These are income
 * ledgers billed on top of the goods — never stock lines — so this file proves the mouse path:
 * adding a ledger, keying an amount or a percentage, and the net payable following each time.
 */

const PRODUCT = {
  id: "prod_1",
  name: "Paracetamol 650mg",
  sel_rate: 100,
  mrp: 100,
  gst_percent: 0,
  units_per_pack: 1,
  unit_name: "pc",
} as unknown as ProductItem;

const BATCH = {
  id: "batch_1",
  product_id: "prod_1",
  batch_no: "B1",
  expiry_date: "2030-12-31",
  selling_rate: 100,
  mrp: 100,
  purchase_rate: 70,
  stock_qty: 50,
} as unknown as ProductBatch;

// One line of 1 × ₹100 at 0%: ₹100.00 payable with no ledgers.
const GOODS_PAYABLE = 100;

async function openPosWithLine() {
  render(
    <MemoryRouter initialEntries={["/pos"]}>
      <PosBillingPage />
    </MemoryRouter>
  );

  await screen.findByLabelText("Scan barcode or type product name");
  posCartService.clearCart();
  posCartService.addProductToCart(PRODUCT, BATCH, 1);
}

const addLedger = () => screen.getByRole("button", { name: /Add ledger/i });
const amountInput = (row = 1) => screen.getByLabelText(`Charge amount row ${row}`) as HTMLInputElement;
const percentInput = (row = 1) => screen.getByLabelText(`Charge percent row ${row}`) as HTMLInputElement;

async function addCourierRow() {
  await waitFor(() => expect(addLedger()).toBeEnabled());
  fireEvent.click(addLedger());
  const select = (await screen.findByLabelText("Charge ledger row 1")) as HTMLSelectElement;
  // The first income ledger of this store presets the row: no second pick needed.
  expect(select.value).toBe("COURIER");
}

describe("POS inline income ledgers (EXP-02)", () => {
  beforeEach(async () => {
    resetMockHandlers();
    sqliteStorage.registerMockIpcHandlers();
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    memoryCache.clear();
    localStorage.clear();
    vi.restoreAllMocks();
    posCartService.clearCart();
    // The ledgers this block offers are the server's; the fixture answers that door
    // with the store's default head set.
    vi.stubGlobal("fetch", withMasters(vi.fn()));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    memoryCache.clear();
    posCartService.clearCart();
  });

  it("adds a courier ledger and prices its GST into the net payable", async () => {
    await openPosWithLine();
    await waitFor(() => expect(screen.getAllByText(/100\.00/).length).toBeGreaterThan(0));

    await addCourierRow();

    fireEvent.change(amountInput(), { target: { value: "100" } });

    // ₹100 goods + ₹100 courier + 18% on the courier line = ₹218.00.
    await waitFor(() => expect(screen.getAllByText(/218\.00/).length).toBeGreaterThan(0));
    expect(screen.getAllByText(/C ₹ 9\.00 \+ S ₹ 9\.00/).length).toBeGreaterThan(0);
  });

  it("takes a percentage of the goods and converts it to the ledger amount", async () => {
    await openPosWithLine();
    await waitFor(() => expect(screen.getAllByText(/100\.00/).length).toBeGreaterThan(0));

    await addCourierRow();

    fireEvent.change(percentInput(), { target: { value: "10" } });
    await waitFor(() => expect(amountInput().value).toBe("10"));

    // ₹100 goods + ₹10 courier + ₹1.80 GST rounds to ₹112.00.
    await waitFor(() => expect(screen.getAllByText(/112\.00/).length).toBeGreaterThan(0));
  });

  it("removes the ledger and the payable returns to the goods alone", async () => {
    await openPosWithLine();
    await waitFor(() => expect(screen.getAllByText(/100\.00/).length).toBeGreaterThan(0));

    await addCourierRow();
    fireEvent.change(amountInput(), { target: { value: "50" } });
    await waitFor(() => expect(screen.getAllByText(/159\.00/).length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: "Remove charge row 1" }));
    await waitFor(() => expect(screen.queryByLabelText("Charge ledger row 1")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getAllByText(/100\.00/).length).toBeGreaterThan(0));
    expect(screen.queryByText(/159\.00/)).not.toBeInTheDocument();
  });
});