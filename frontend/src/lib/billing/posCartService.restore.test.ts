import { beforeEach, describe, expect, it } from "vitest";
import { posCartService } from "./posCartService";
import type { ProductBatch, ProductItem } from "../masters/productsStore";

const PRODUCT = { id: "p1", name: "Item", sel_rate: 30, mrp: 33.6, gst_percent: 12, units_per_pack: 10 } as unknown as ProductItem;
const BATCH = { id: "b1", product_id: "p1", batch_no: "B1", expiry_date: "2030-12-31", selling_rate: 30, stock_qty: 100 } as unknown as ProductBatch;

describe("bringing a line back", () => {
  beforeEach(() => posCartService.clearCart());

  it("keeps the rate that was typed on a held line", () => {
    const { line } = posCartService.addProductToCart(PRODUCT, BATCH, 1);
    posCartService.updateLinePrice(line.id, 25);
    const held = JSON.parse(JSON.stringify(posCartService.getLines()[0]));

    posCartService.clearCart();
    posCartService.restoreHeldLine(held);

    expect(posCartService.getLines()[0].unit_price).toBe(25);
    expect(posCartService.getTotals().grand_total).toBe(25);
  });

  it("marks a new bill so an older delete cannot be undone into it", () => {
    const before = posCartService.getCartGeneration();
    posCartService.clearCart();
    expect(posCartService.getCartGeneration()).not.toBe(before);
  });
});
