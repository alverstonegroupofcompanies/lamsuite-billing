import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { PosGridRow } from "./PosGridRow";
import type { PosCartLine } from "../lib/billing/posCartService";
import type { ProductBatch, ProductItem } from "../lib/masters/productsStore";
import type { ColumnSetting } from "../lib/settings/companySettingsService";

/**
 * The grid row is where a cashier changes their mind about an item, so these tests pin
 * which control opens what: the product name opens the catalog picker, the batch and
 * expiry cells open the batch picker, and the Alt+E chip keeps opening the catalog
 * editor. Each click must also stop there — selecting the row is a separate act.
 */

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
  stock_qty: 40,
  mrp: 71,
  selling_rate: 45,
};

const LINE: PosCartLine = {
  id: "line_1",
  product: LEVOS,
  selectedBatch: LEVOS_BATCH,
  qty: 2,
  loose_qty: 0,
  unit_price: 45,
  discount_percent: 0,
  discount_amount: 0,
  rate_basis: "sel_rate",
  calculated: {
    gross_amount: 90,
    discount_amount: 0,
    net_amount: 90,
    taxable_amount: 90,
    cgst_amount: 2.25,
    sgst_amount: 2.25,
    igst_amount: 0,
    total_tax: 4.5,
    total_amount: 94.5,
  },
};

const COLS: ColumnSetting[] = [
  { id: "idx", label: "#", visible: true, order: 0, width: 40 },
  { id: "product_name", label: "Product", visible: true, order: 1, width: 260 },
  { id: "batch_no", label: "Batch", visible: true, order: 2, width: 90 },
  { id: "expiry_date", label: "Expiry", visible: true, order: 3, width: 90 },
];

function setup(props: Partial<ComponentProps<typeof PosGridRow>> = {}) {
  const handlers = {
    onSelectRow: vi.fn(),
    onEditProductBatch: vi.fn(),
    onChangeProduct: vi.fn(),
    onChangeBatch: vi.fn(),
  };
  render(
    <table>
      <tbody>
        <PosGridRow idx={0} line={LINE} visibleCols={COLS} {...handlers} {...props} />
      </tbody>
    </table>
  );
  return handlers;
}

it("opens the product picker from the product name, without also selecting the row", () => {
  const { onSelectRow, onChangeProduct, onEditProductBatch } = setup();

  fireEvent.click(screen.getByRole("button", { name: "LEVAS M10" }));

  expect(onChangeProduct).toHaveBeenCalledTimes(1);
  expect(onSelectRow).not.toHaveBeenCalled();
  expect(onEditProductBatch).not.toHaveBeenCalled();
});

it("opens the batch picker from both the batch number and the expiry cell", () => {
  const { onChangeBatch, onEditProductBatch, onSelectRow } = setup();

  const cells = screen.getAllByTitle("Click to change this line's batch");
  expect(cells).toHaveLength(2);
  expect(cells[0]).toHaveTextContent("BTD-C0115A");

  fireEvent.click(cells[0]);
  fireEvent.click(cells[1]);

  expect(onChangeBatch).toHaveBeenCalledTimes(2);
  expect(onSelectRow).not.toHaveBeenCalled();
  expect(onEditProductBatch).not.toHaveBeenCalled();
});

it("falls back to the Alt+E editor when a batch picker is not wired up", () => {
  const { onChangeBatch, onEditProductBatch } = setup({ onChangeBatch: undefined });

  fireEvent.click(screen.getByText("BTD-C0115A"));

  expect(onChangeBatch).not.toHaveBeenCalled();
  expect(onEditProductBatch).toHaveBeenCalledTimes(1);
});

it("keeps the Alt+E chip on the catalog editor", () => {
  const { onEditProductBatch, onChangeProduct } = setup();

  fireEvent.click(screen.getByRole("button", { name: /Edit Alt\+E/ }));

  expect(onEditProductBatch).toHaveBeenCalledTimes(1);
  expect(onChangeProduct).not.toHaveBeenCalled();
});

it("leaves the product name inert where there is no picker to open", () => {
  setup({ onChangeProduct: undefined });

  expect(screen.queryByRole("button", { name: "LEVAS M10" })).toBeNull();
  expect(screen.getByText("LEVAS M10")).toBeInTheDocument();
});

it("offers nothing to change on the empty draft row", () => {
  const { onChangeBatch, onEditProductBatch } = setup({ line: null, isDraft: true });

  expect(screen.queryByRole("button", { name: "LEVAS M10" })).toBeNull();
  const blanks = screen.getAllByText("-");
  expect(blanks).toHaveLength(2);

  fireEvent.click(blanks[0]);
  fireEvent.click(blanks[1]);

  expect(onChangeBatch).not.toHaveBeenCalled();
  expect(onEditProductBatch).not.toHaveBeenCalled();
});

/**
 * Trade rates are opt-in POS columns. When a store turns them on, the cell is the
 * control: one click bills the line on that documented rate, the next puts the
 * selling rate back. A rate the master does not hold stays a dash rather than a zero
 * a cashier could bill on.
 */
const TRADE_PRODUCT: ProductItem = { ...LEVOS, ptr: 38, pts: 35, ptss: 33 };

const TRADE_COLS: ColumnSetting[] = [
  ...COLS,
  { id: "rate", label: "Rate (₹)", visible: true, order: 7, width: 85 },
  { id: "ptr", label: "PTR (₹)", visible: true, order: 7, width: 80 },
  { id: "pts", label: "PTS (₹)", visible: true, order: 7, width: 80 },
  { id: "ptss", label: "PTSS (₹)", visible: true, order: 7, width: 80 },
];

const tradeSetup = (props: Partial<ComponentProps<typeof PosGridRow>> = {}) =>
  setup({
    visibleCols: TRADE_COLS,
    line: { ...LINE, product: TRADE_PRODUCT },
    ...props,
  });

it("re-bases the line on PTR when the PTR cell is clicked", () => {
  const onRateChange = vi.fn();
  tradeSetup({ onRateChange });

  fireEvent.click(screen.getByRole("button", { name: "₹ 38.00" }));

  expect(onRateChange).toHaveBeenCalledWith(38, "ptr");
});

it("puts the selling rate back when the same trade cell is clicked again", () => {
  const onRateChange = vi.fn();
  tradeSetup({
    line: { ...LINE, product: TRADE_PRODUCT, unit_price: 38, rate_basis: "ptr" },
    onRateChange,
  });

  expect(screen.getByText(/billed on PTR/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "₹ 38.00" }));

  expect(onRateChange).toHaveBeenCalledWith(45, "sel_rate");
});

it("leaves a trade rate the master never held unbillable", () => {
  tradeSetup({ line: { ...LINE, product: { ...LEVOS, ptr: 38 } } });

  expect(screen.getByRole("button", { name: "₹ 38.00" })).toBeInTheDocument();
  expect(screen.getAllByText("-")).toHaveLength(2);
});
