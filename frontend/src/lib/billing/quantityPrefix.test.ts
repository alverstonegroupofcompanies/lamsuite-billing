import { describe, it, expect } from "vitest";
import { parseBillingEntry, billQuantity, canSellLoose, quantityText } from "./quantityPrefix";

const strip = { units_per_pack: 10 } as any;
const batch = {} as any;

describe("billing search quantity prefix", () => {
  it.each([
    ["dolo", 1, 0, "dolo"],
    ["3*dolo", 3, 0, "dolo"],
    ["3xdolo", 3, 0, "dolo"],
    ["4L*dolo", 0, 4, "dolo"],
    ["4 l * dolo 650", 0, 4, "dolo 650"],
    ["2+4*dolo", 2, 4, "dolo"],
    ["0+4L*dolo", 0, 4, "dolo"],
    ["1.5*sugar", 1.5, 0, "sugar"],
    ["8901234567890", 1, 0, "8901234567890"],
    ["0*dolo", 1, 0, "0*dolo"],
    ["4L*", 1, 0, "4L*"],
  ])("reads %s", (input, qty, loose, query) => {
    expect(parseBillingEntry(input)).toEqual({ qty, loose, query });
  });

  it("turns loose units that fill a pack into a pack", () => {
    expect(billQuantity(strip, batch, 0, 14)).toEqual({ packs: 1, loose: 4 });
    expect(billQuantity(strip, batch, 2, 4)).toEqual({ packs: 2, loose: 4 });
    expect(billQuantity(strip, batch, 3, 0)).toEqual({ packs: 3, loose: 0 });
  });

  it("knows which products are sold loose", () => {
    expect(canSellLoose(strip)).toBe(true);
    expect(canSellLoose({ units_per_pack: 1 } as any)).toBe(false);
    expect(canSellLoose({ units_per_pack: 10, allow_loose_sale: false } as any)).toBe(false);
  });

  it("words the quantity", () => {
    expect([quantityText(2, 0), quantityText(0, 4), quantityText(2, 4)]).toEqual(["2", "4 loose", "2 + 4 loose"]);
  });
});
