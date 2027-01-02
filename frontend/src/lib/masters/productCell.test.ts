import { describe, expect, it } from "vitest";
import { productCellChange } from "./productCell";

const product: any = { id: "1", name: "Item", mrp: 100, sel_rate: 90, gst_percent: 5 };

describe("a cell typed into the products sheet", () => {
  it("changes only its own field", () => {
    expect(productCellChange(product, "sel_rate", " 95 ")).toEqual({ changes: { sel_rate: 95 } });
    expect(productCellChange(product, "location", "R1 / S2")).toEqual({ changes: { rack_location: "R1", shelf_location: "S2" } });
    expect(productCellChange(product, "hsn_sac_code", "")).toEqual({ changes: { hsn_sac_code: "" } });
  });

  it("refuses a rate above the MRP, a blank name and a non-number", () => {
    expect(productCellChange(product, "sel_rate", "101")).toHaveProperty("error");
    expect(productCellChange(product, "mrp", "80")).toHaveProperty("error");
    expect(productCellChange(product, "name", "  ")).toHaveProperty("error");
    expect(productCellChange(product, "mrp", "abc")).toHaveProperty("error");
  });
});
