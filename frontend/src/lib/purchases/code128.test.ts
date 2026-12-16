import { describe, expect, it } from "vitest";
import { CODE128_PATTERNS, code128Svg } from "./code128";

describe("code128", () => {
  it("has a distinct 11-module pattern per symbol and a 13-module stop", () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    expect(new Set(CODE128_PATTERNS).size).toBe(107);
    const widths = CODE128_PATTERNS.map((p) => Array.from(p, Number).reduce((a, b) => a + b, 0));
    expect(widths.slice(0, 106).every((w) => w === 11)).toBe(true);
    expect(widths[106]).toBe(13);
  });

  it("draws start, data, checksum and stop with quiet zones", () => {
    // start + 4 characters + checksum = 6 * 11, stop 13, quiet zones 20
    expect(code128Svg("1100")).toContain('viewBox="0 0 99 1"');
    expect(code128Svg("")).toBe("");
    expect(code128Svg("അ")).toBe("");
  });
});
