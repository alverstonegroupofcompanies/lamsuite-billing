import { describe, expect, it } from "vitest";
import { orderToBillLines } from "./orderToBillLines";

const dolo = { id: "1", name: "Dolo 650", mrp: 33.6, sel_rate: 30, gst_percent: 12, units_per_pack: 15, unit_name: "STRIP", is_active: true };
const line = { product_id: "1", product_name: "Dolo 650", ordered_qty: 10, purchase_rate: 22.4, gst_percent: 12 };

describe("orderToBillLines", () => {
  it("takes the pack size and prices from the product", () => {
    expect(orderToBillLines([line], [dolo])[0]).toMatchObject({
      pack_qty: 10, units_per_pack: 15, unit_name: "STRIP", mrp: 33.6, selling_rate: 30, purchase_rate: 22.4,
    });
  });

  it("asks only for what has not arrived", () => {
    expect(orderToBillLines([{ ...line, received_qty: 4 }], [dolo])[0].pack_qty).toBe(6);
    expect(orderToBillLines([{ ...line, received_qty: 10 }], [dolo])).toHaveLength(0);
  });

  it("keeps a line whose product is not in the catalog", () => {
    expect(orderToBillLines([line], [])[0]).toMatchObject({ units_per_pack: 1, pack_qty: 10 });
  });
});
