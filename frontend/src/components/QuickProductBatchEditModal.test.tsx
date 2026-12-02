import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QuickProductBatchEditModal } from "./QuickProductBatchEditModal";
import type { PosCartLine } from "../lib/billing/posCartService";
import type { ProductItem, ProductBatch } from "../lib/masters/productsStore";

/**
 * The Alt+E editor changes the catalog record behind a line. Choosing a different
 * product or batch is the grid's pickers, not this window's — so what is left to prove
 * here is that the Stock Qty field only appears when the store's switch is open, and
 * that a closed switch keeps stock out of the payload entirely.
 */

const isPosStockEditAllowed = vi.fn();

vi.mock("../lib/settings/companySettingsService", () => ({
  companySettingsService: {
    isPosStockEditAllowed: () => isPosStockEditAllowed(),
  },
}));

const LEVOS: ProductItem = {
  id: "p_levos",
  name: "LEVAS M10",
  barcode: "9645440427",
  hsn_sac_code: "30049099",
  mrp: 71,
  sel_rate: 45,
  gst_percent: 5,
  units_per_pack: 1,
  unit_name: "pc",
  is_active: true,
};

const LEVOS_BATCH: ProductBatch = {
  id: "b_levos_1",
  product_id: "p_levos",
  batch_no: "BTD-C0115A",
  expiry_date: "2028-02-28",
  stock_qty: -8079,
  mrp: 71,
  selling_rate: 45,
};

const line = (): PosCartLine => ({
  id: "line_1",
  product: LEVOS,
  selectedBatch: LEVOS_BATCH,
  qty: 7,
  loose_qty: 0,
  unit_price: 45,
  discount_percent: 0,
  discount_amount: 0,
  rate_basis: "sel_rate",
  calculated: {
    gross_amount: 315,
    discount_amount: 0,
    net_amount: 315,
    taxable_amount: 300,
    cgst_amount: 7.5,
    sgst_amount: 7.5,
    igst_amount: 0,
    total_tax: 15,
    total_amount: 315,
  },
});

function setup(onSave = vi.fn()) {
  render(<QuickProductBatchEditModal isOpen line={line()} onClose={() => {}} onSave={onSave} />);
  return onSave;
}

beforeEach(() => {
  isPosStockEditAllowed.mockReset();
});

describe("Stock Qty override switch", () => {
  it("hides the field and withholds stock_qty when the store has not opened it", async () => {
    isPosStockEditAllowed.mockReturnValue(false);
    const onSave = setup();

    expect(screen.queryByPlaceholderText("0")).toBeNull();
    // The cashier still needs to see availability, only not to be able to set it.
    expect(screen.getByText("Stock On Hand")).toBeInTheDocument();
    expect(screen.getByText("Stock On Hand").parentElement).toHaveTextContent("-8079");

    fireEvent.click(screen.getByRole("button", { name: /Apply & Save/i }));

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][2]).not.toHaveProperty("stock_qty");
  });

  it("sends the typed stock when the store has opened it", async () => {
    isPosStockEditAllowed.mockReturnValue(true);
    const onSave = setup();

    fireEvent.change(screen.getByPlaceholderText("0"), { target: { value: "55" } });
    fireEvent.click(screen.getByRole("button", { name: /Apply & Save/i }));

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][2].stock_qty).toBe(55);
  });

  it("offers no product or batch chooser — those are the grid pickers", () => {
    isPosStockEditAllowed.mockReturnValue(false);
    setup();

    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryByText(/Change Product & Batch/)).toBeNull();
    expect(screen.queryByText(/Replace with another product/)).toBeNull();
  });
});
