import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PosGridRow } from "./PosGridRow";
import type { PosCartLine } from "../lib/billing/posCartService";
import type { ColumnSetting } from "../lib/settings/companySettingsService";
import { billQuantity, isLooseOnly } from "../lib/billing/quantityPrefix";
import { posCartService } from "../lib/billing/posCartService";
import { companySettingsService } from "../lib/settings/companySettingsService";
import { billedQtyText, printedRate } from "../lib/printing/printingEngine";

/** "Sell loose only": a store default that each item may override. */

const product = (extra: Record<string, unknown> = {}) =>
  ({ id: "p1", name: "Dolo 650", mrp: 30, sel_rate: 30, gst_percent: 12, units_per_pack: 15, sub_unit_name: "tab", is_active: true, ...extra }) as any;
const batch = { id: "b1", product_id: "p1", batch_no: "A1", expiry_date: "2029-12-31", stock_qty: 300, mrp: 30, selling_rate: 30 } as any;

const storeDefault = (on: boolean) =>
  vi.spyOn(companySettingsService, "getSettings").mockReturnValue({
    ...companySettingsService.getSettings(),
    sell_loose_only: on,
  });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  posCartService.clearCart();
});

describe("loose-only rule", () => {
  it.each([
    [false, null, false],
    [false, true, true],
    [false, false, false],
    [true, null, true],
    [true, undefined, true],
    [true, true, true],
    [true, false, false],
  ])("store %s, item %s → %s", (store, own, expected) => {
    storeDefault(store);
    expect(isLooseOnly(product({ loose_only: own }))).toBe(expected);
  });

  it("never applies to an item sold in whole packs", () => {
    storeDefault(true);
    expect(isLooseOnly(product({ units_per_pack: 1 }))).toBe(false);
    expect(isLooseOnly(product({ allow_loose_sale: false, loose_only: true }))).toBe(false);
  });

  it("reads a typed quantity as loose units", () => {
    storeDefault(true);
    expect(billQuantity(product(), batch, 10, 0)).toEqual({ packs: 0, loose: 10 });
    expect(billQuantity(product(), batch, 1, 0)).toEqual({ packs: 0, loose: 1 });
    expect(billQuantity(product(), batch, 0, 20)).toEqual({ packs: 0, loose: 20 });
    expect(billQuantity(product(), batch, 2, 4)).toEqual({ packs: 0, loose: 34 });
  });

  it("prices each unit at the pack rate over the pack size, and adds scans up", () => {
    storeDefault(true);
    posCartService.addProductToCart(product(), batch, 0, 1);
    const { line } = posCartService.addProductToCart(product(), batch, 0, 19);
    expect([line.qty, line.loose_qty]).toEqual([0, 20]);
    expect(line.calculated.gross_amount).toBe(40);
  });

  it("prints the rate of one unit only beside a wholly loose quantity", () => {
    expect(printedRate({ qty: 0, loose_qty: 20 }, 30, 15)).toBe(2);
    expect(printedRate({ qty: "0", loose_qty: "2" }, 140, 15)).toBe(9.33);
    expect(printedRate({ qty: 1, loose_qty: 5 }, 30, 15)).toBe(30);
    expect(printedRate({ qty: 2, loose_qty: 0 }, 30, 15)).toBe(30);
    expect(printedRate({ qty: 0, loose_qty: 20, rate_basis: "loose_rate" }, 2, 15)).toBe(2);
  });

  it("prints a loose-only quantity without a zero pack count", () => {
    expect(billedQtyText(0, 20)).toBe("20L");
    expect(billedQtyText("0", "20", " + ")).toBe("20L");
    expect(billedQtyText(2, 5, " + ")).toBe("2 + 5L");
    expect(billedQtyText(3, 0)).toBe("3");
  });
});

describe("loose-only bill line", () => {
  const columns: ColumnSetting[] = [
    { id: "qty", label: "Qty", visible: true, order: 1, width: 100 },
    { id: "free_qty", label: "Free", visible: true, order: 2, width: 100 },
  ];

  const show = (own: boolean | null, singleQty = false) => {
    posCartService.addProductToCart(product({ loose_only: own }), batch, 1, 5);
    const line: PosCartLine = posCartService.getLines()[0];
    const onQtyChange = vi.fn();
    render(
      <table>
        <tbody>
          <PosGridRow idx={0} line={line} visibleCols={columns} onQtyChange={onQtyChange} singleQty={singleQty} />
        </tbody>
      </table>
    );
    return onQtyChange;
  };

  it("shows one box holding every unit, and writes back loose units", () => {
    storeDefault(true);
    const onQtyChange = show(null);
    expect(screen.queryByLabelText("Pack quantity")).toBeNull();
    const box = screen.getAllByTitle("Enter quantity")[0] as HTMLInputElement;
    expect(box.value).toBe("20");
    expect(box.id).toMatch(/^qty-input-.*-pack$/);
    fireEvent.change(box, { target: { value: "25" } });
    expect(onQtyChange).toHaveBeenLastCalledWith(0, 25);
  });

  it("takes one cell across the three quantity columns", () => {
    storeDefault(false);
    show(true);
    expect(screen.getAllByTitle("Enter quantity")[0].closest("td")!.colSpan).toBe(3);
  });

  it("is one plain cell under a single Qty column, with packs still editable for an item set to packs", () => {
    storeDefault(true);
    show(false, true);
    const cell = screen.getAllByTitle(/Enter .* count/)[0].closest("td")!;
    expect(cell.colSpan).toBe(1);
    expect(cell.querySelectorAll("input")).toHaveLength(2);
  });

  it("quotes rate and MRP per tablet, and hands a typed rate back per pack", () => {
    storeDefault(true);
    posCartService.addProductToCart(product({ sub_unit_name: "tab" }), batch, 0, 10);
    const line = posCartService.getLines()[0];
    const onRateChange = vi.fn();
    render(
      <table>
        <tbody>
          <PosGridRow
            idx={0}
            line={line}
            visibleCols={[
              { id: "mrp", label: "MRP", visible: true, order: 1, width: 100 },
              { id: "rate", label: "Rate", visible: true, order: 2, width: 100 },
            ]}
            onMrpCommit={() => {}}
            onRateChange={onRateChange}
          />
        </tbody>
      </table>
    );
    const rate = screen.getByLabelText("Selling rate") as HTMLInputElement;
    expect(rate.value).toBe("2.00");
    expect((screen.getByLabelText("MRP") as HTMLInputElement).value).toBe("2.00");
    expect(screen.getAllByText("/tab")).toHaveLength(2);
    expect(screen.queryByLabelText("switch to unit rate")).toBeNull();
    expect(line.calculated.gross_amount).toBe(20);

    fireEvent.change(rate, { target: { value: "2.50" } });
    fireEvent.blur(rate);
    expect(onRateChange).toHaveBeenLastCalledWith(37.5, "sel_rate");
  });

  it("keeps pack and loose boxes for an item set to packs", () => {
    storeDefault(true);
    show(false);
    expect(screen.getByLabelText("Pack quantity")).toBeTruthy();
    expect(screen.getByLabelText("Loose quantity")).toBeTruthy();
  });
});
