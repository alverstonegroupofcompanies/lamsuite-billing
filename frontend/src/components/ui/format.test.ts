import { describe, expect, it } from "vitest";
import { formatINR, formatIndian, groupIndian, parseIndian } from "./format";

describe("Indian number format", () => {
  it("groups by lakh and crore", () => {
    expect(groupIndian("1")).toBe("1");
    expect(groupIndian("999")).toBe("999");
    expect(groupIndian("1000")).toBe("1,000");
    expect(groupIndian("123456")).toBe("1,23,456");
    expect(groupIndian("12345678")).toBe("1,23,45,678");
  });

  it("formats rupees with two decimals", () => {
    expect(formatINR(123456)).toBe("₹1,23,456.00");
    expect(formatINR(1321)).toBe("₹1,321.00");
    expect(formatINR(0)).toBe("₹0.00");
    expect(formatINR("1343.4")).toBe("₹1,343.40");
    expect(formatINR(-22.34)).toBe("−₹22.34");
    expect(formatINR(-0.001)).toBe("₹0.00");
  });

  it("rounds half away from zero without binary drift", () => {
    expect(formatIndian(1.005)).toBe("1.01");
    expect(formatIndian(2.675)).toBe("2.68");
    expect(formatIndian(-0.06)).toBe("−0.06");
    expect(formatIndian(1234.5, { decimals: 0 })).toBe("1,235");
  });

  it("returns empty text for missing values", () => {
    expect(formatINR(null)).toBe("");
    expect(formatINR(undefined)).toBe("");
    expect(formatINR("abc")).toBe("");
    expect(formatINR(Number.NaN)).toBe("");
  });

  it("parses what people type", () => {
    expect(parseIndian("1,23,456.50")).toBe(123456.5);
    expect(parseIndian("₹ 1,234")).toBe(1234);
    expect(parseIndian("−12")).toBe(-12);
    expect(parseIndian("")).toBeNull();
    expect(parseIndian("12a")).toBeNull();
  });
});
