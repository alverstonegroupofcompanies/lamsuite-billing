import { describe, expect, it } from "vitest";
import { EMPTY_OPENING_BATCH, openingBatchRate, readOpeningBatch } from "./openingBatch";

const product = { mrp: 33.6, sel_rate: 30, ptr: 22, units_per_pack: 15 };
const typed = { ...EMPTY_OPENING_BATCH, batchNo: " dl9 ", expiry: "12/99", packs: "4", loose: "" };
const errorOf = (r: ReturnType<typeof readOpeningBatch>) => (r && "error" in r ? r.error : "");

describe("openingBatchRate", () => {
  const noCost = { mrp: 112, sel_rate: 112, gst_percent: 12 };
  const pricing = { defaultMargin: 20, mrpIncludesTax: true };

  it("keeps the product's cost and shows its margin", () => {
    expect(openingBatchRate(EMPTY_OPENING_BATCH, { ...noCost, ptr: 75 }, pricing)).toEqual({
      rate: "75",
      margin: "25",
    });
  });

  it("works the rate out from the store's margin when the product has no cost", () => {
    expect(openingBatchRate(EMPTY_OPENING_BATCH, noCost, pricing)).toEqual({ rate: "80", margin: "20" });
  });

  it("lets a typed margin or rate win, and saves it", () => {
    const saved = (over: object) => {
      const r = readOpeningBatch({ ...typed, ...over }, { ...noCost, ptr: 75 }, [], pricing);
      return r && "payload" in r ? r.payload.purchase_rate : errorOf(r);
    };
    expect(saved({ margin: "10" })).toBe(90);
    expect(saved({ purchaseRate: "66.5" })).toBe(66.5);
    expect(saved({ margin: "100" })).toMatch(/Margin/);
  });
});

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

  it("adds loose units to the full packs", () => {
    const stockOf = (packs: string, loose: string) => {
      const r = readOpeningBatch({ ...typed, packs, loose }, product);
      return r && "payload" in r ? r.payload.stock_qty : errorOf(r);
    };
    expect(stockOf("4", "7")).toBe(67);
    expect(stockOf("", "7")).toBe(7);
    expect(stockOf("4", "1.5")).toMatch(/whole number/);
    expect(stockOf("-1", "20")).toMatch(/in stock/);
  });

  it("ignores loose stock when a pack is one unit", () => {
    const r = readOpeningBatch({ ...typed, loose: "7" }, { ...product, units_per_pack: 1 });
    expect(r).toEqual({ payload: expect.objectContaining({ stock_qty: 4 }) });
  });

  it("refuses a half filled or unsellable batch", () => {
    expect(errorOf(readOpeningBatch({ ...typed, batchNo: "" }, product))).toMatch(/batch number/);
    expect(errorOf(readOpeningBatch({ ...typed, expiry: "" }, product))).toMatch(/MM\/YY/);
    expect(errorOf(readOpeningBatch({ ...typed, expiry: "01/20" }, product))).toMatch(/past/);
    expect(errorOf(readOpeningBatch({ ...typed, packs: "" }, product))).toMatch(/in stock/);
    expect(errorOf(readOpeningBatch(typed, { ...product, mrp: 0 }))).toMatch(/MRP/);
    expect(errorOf(readOpeningBatch(typed, product, ["DL9"]))).toMatch(/already has/);
  });
});
