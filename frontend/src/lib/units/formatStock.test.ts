import { describe, expect, it } from "vitest";
import { formatStock } from "./formatStock";

describe("formatStock", () => {
  it("reads tablets as strips.tablets", () => {
    expect(formatStock(155, 15)).toBe("10.5");
    expect(formatStock(164, 15)).toBe("10.14");
    expect(formatStock(165, 15)).toBe("11");
    expect(formatStock(5, 15)).toBe("0.5");
    expect(formatStock(-16, 15)).toBe("-1.1");
    expect(formatStock("45.000", 15)).toBe("3");
  });

  it("leaves items without a pack as a plain count", () => {
    expect(formatStock(12, 1)).toBe("12");
    expect(formatStock(2.5, undefined)).toBe("2.5");
  });
});
