import { describe, it, expect } from "vitest";
import { creditNotePrintRate } from "./creditNoteRate";

describe("the rate printed on a reprinted credit note", () => {
  it("reads it off the amount where an older note holds the strip price against tablets", () => {
    expect(creditNotePrintRate({ qty: 6, unit_price: 90, total_amount: 36 })).toBe(6);
  });

  it("keeps the stored rate when GST was added on top of it", () => {
    expect(creditNotePrintRate({ qty: 1, unit_price: 100, total_amount: 112 })).toBe(100);
  });

  it("keeps the stored rate of a discounted or highly taxed line", () => {
    expect(creditNotePrintRate({ qty: 2, unit_price: 100, total_amount: 80, discount_amount: 120 })).toBe(100);
    expect(creditNotePrintRate({ qty: 1, unit_price: 100, total_amount: 140 })).toBe(100);
  });

  it("keeps the stored rate when loose pieces are on the line", () => {
    expect(creditNotePrintRate({ qty: 1, loose_qty: 5, unit_price: 90, total_amount: 30 })).toBe(90);
  });
});
