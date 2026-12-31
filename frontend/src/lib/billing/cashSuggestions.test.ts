import { describe, expect, it } from "vitest";
import { billingTenderService, cashSuggestions } from "./billingTenderService";

describe("cash received buttons", () => {
  it("offers the exact amount and round sums above it", () => {
    expect(cashSuggestions(138)).toEqual([138, 140, 150, 200, 500, 2000]);
    expect(cashSuggestions(392)).toEqual([392, 400, 500, 2000]);
    expect(cashSuggestions(0)).toEqual([]);
  });

  it("gives ₹362 back when ₹500 is handed over for ₹138", () => {
    const [, , , , note] = cashSuggestions(138);
    const result = billingTenderService.calculateTenderBalance(138, [{ mode: "Cash", amount: note }]);
    expect(result.changeDue).toBe(362);
  });
});
