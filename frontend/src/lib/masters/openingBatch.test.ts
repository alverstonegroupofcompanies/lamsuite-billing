import { describe, expect, it } from "vitest";
import { EMPTY_OPENING_BATCH, readOpeningBatch } from "./openingBatch";

const product = { mrp: 33.6, sel_rate: 30, ptr: 22, units_per_pack: 15 };
const typed = { batchNo: " dl9 ", expiry: "12/99", packs: "4" };
const errorOf = (r: ReturnType<typeof readOpeningBatch>) => (r && "error" in r ? r.error : "");

describe("readOpeningBatch", () => {
  it("is skipped when nothing was typed", () => {
    expect(readOpeningBatch(EMPTY_OPENING_BATCH, product)).toBeNull();
  });

  it("takes prices from the product and counts stock in single units", () => {
    expect(readOpeningBatch(typed, product)).toEqual({
      payload: expect.objectContaining({
        batch_no: "DL9",
        stock_qty: 60,
        units_per_pack: 15,
        mrp: 33.6,
        selling_rate: 30,
        purchase_rate: 22,
      }),
    });
  });

  it("refuses a half filled or unsellable batch", () => {
    expect(errorOf(readOpeningBatch({ ...typed, batchNo: "" }, product))).toMatch(/batch number/);
    expect(errorOf(readOpeningBatch({ ...typed, expiry: "" }, product))).toMatch(/MM\/YY/);
    expect(errorOf(readOpeningBatch({ ...typed, expiry: "01/20" }, product))).toMatch(/past/);
    expect(errorOf(readOpeningBatch({ ...typed, packs: "" }, product))).toMatch(/packs/);
    expect(errorOf(readOpeningBatch(typed, { ...product, mrp: 0 }))).toMatch(/MRP/);
    expect(errorOf(readOpeningBatch(typed, product, ["DL9"]))).toMatch(/already has/);
  });
});
