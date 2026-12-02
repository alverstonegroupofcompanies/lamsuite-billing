import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProductPickerModal } from "./ProductPickerModal";
import type { ProductItem } from "../../lib/masters/productsStore";

/**
 * The popup a cashier gets for changing a line's product. It has to be operable at
 * till speed without leaving the keyboard, so these tests drive it the way a counter
 * would: type, walk with arrows, take with Enter — and check a click lands the same.
 */

// The picker scrolls the highlighted row into view, and jsdom ships no such method.
Element.prototype.scrollIntoView = vi.fn();

const getAllProducts = vi.fn();
const searchProducts = vi.fn();

vi.mock("../../lib/masters/productsStore", () => ({
  productsStore: {
    getAllProducts: () => getAllProducts(),
    searchProducts: (q: string) => searchProducts(q),
  },
}));

const product = (id: string, name: string): ProductItem => ({
  id,
  name,
  barcode: `890${id}`,
  hsn_sac_code: "30049099",
  mrp: 100,
  sel_rate: 90,
  gst_percent: 12,
  units_per_pack: 10,
  unit_name: "strip",
  sub_unit_name: "tablet",
  current_stock: 50,
  is_active: true,
});

const CATALOG = [product("p1", "LEVAS M10"), product("p2", "ALFE P"), product("p3", "Mc.Pain Gel")];

function setup(onSelect = vi.fn()) {
  render(<ProductPickerModal isOpen onClose={() => {}} onSelect={onSelect} />);
  return onSelect;
}

beforeEach(() => {
  getAllProducts.mockReset();
  searchProducts.mockReset();
  getAllProducts.mockResolvedValue(CATALOG);
  searchProducts.mockResolvedValue([CATALOG[1]]);
});

it("lists the catalog as soon as it opens, before anything is typed", async () => {
  setup();

  await waitFor(() => expect(screen.getByText("LEVAS M10")).toBeInTheDocument());
  expect(screen.getByText("ALFE P")).toBeInTheDocument();
  expect(screen.getByText("Mc.Pain Gel")).toBeInTheDocument();
  expect(screen.getByText("3 products")).toBeInTheDocument();
});

it("replaces the list with the matches for what the cashier types", async () => {
  setup();

  await waitFor(() => expect(screen.getByText("3 products")).toBeInTheDocument());
  fireEvent.change(screen.getByLabelText("Search catalog"), { target: { value: "alfe" } });

  await waitFor(() => expect(searchProducts).toHaveBeenCalledWith("alfe"));
  await waitFor(() => expect(screen.getByText("1 product")).toBeInTheDocument());
  expect(screen.queryByText("LEVAS M10")).toBeNull();
});

it("takes the highlighted row on Enter, and walks the list with arrows", async () => {
  const onSelect = setup();

  await waitFor(() => expect(screen.getByText("LEVAS M10")).toBeInTheDocument());

  fireEvent.keyDown(window, { key: "ArrowDown" });
  fireEvent.keyDown(window, { key: "Enter" });

  await waitFor(() => expect(onSelect).toHaveBeenCalled());
  expect(onSelect.mock.calls[0][0].id).toBe("p2");
});

it("wraps past the last row instead of dead-ending", async () => {
  const onSelect = setup();

  await waitFor(() => expect(screen.getByText("LEVAS M10")).toBeInTheDocument());

  fireEvent.keyDown(window, { key: "ArrowUp" });
  fireEvent.keyDown(window, { key: "Enter" });

  await waitFor(() => expect(onSelect).toHaveBeenCalled());
  expect(onSelect.mock.calls[0][0].id).toBe("p3");
});

it("takes the row that was clicked", async () => {
  const onSelect = setup();

  await waitFor(() => expect(screen.getByText("Mc.Pain Gel")).toBeInTheDocument());
  fireEvent.click(screen.getByText("Mc.Pain Gel"));

  await waitFor(() => expect(onSelect).toHaveBeenCalled());
  expect(onSelect.mock.calls[0][0].id).toBe("p3");
});

it("closes without touching the line when the cashier backs out", async () => {
  const onClose = vi.fn();
  const onSelect = vi.fn();
  render(<ProductPickerModal isOpen onClose={onClose} onSelect={onSelect} />);

  await waitFor(() => expect(screen.getByText("LEVAS M10")).toBeInTheDocument());
  fireEvent.click(screen.getByRole("button", { name: "Cancel (Esc)" }));

  expect(onClose).toHaveBeenCalled();
  expect(onSelect).not.toHaveBeenCalled();
});

it("names the not-found state instead of showing a blank panel", async () => {
  searchProducts.mockResolvedValue([]);
  setup();

  await waitFor(() => expect(screen.getByText("LEVAS M10")).toBeInTheDocument());
  fireEvent.change(screen.getByLabelText("Search catalog"), { target: { value: "xyz" } });

  await waitFor(() => expect(screen.getByText(/No catalog product matches/)).toBeInTheDocument());
});

it("does not offer to invent a product from a line change", async () => {
  searchProducts.mockResolvedValue([]);
  setup();

  await waitFor(() => expect(screen.getByText("LEVAS M10")).toBeInTheDocument());
  fireEvent.change(screen.getByLabelText("Search catalog"), { target: { value: "xyz" } });

  await waitFor(() => expect(screen.getByText(/No catalog product matches/)).toBeInTheDocument());
  expect(screen.queryByTestId("product-search-quick-add")).toBeNull();
});
