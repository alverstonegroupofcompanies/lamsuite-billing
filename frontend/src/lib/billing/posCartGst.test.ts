import { beforeEach, describe, expect, it } from "vitest";
import { lineGst, posCartService } from "./posCartService";

const product: any = { id: "p1", name: "Item", mrp: 118, sel_rate: 118, gst_percent: 18, units_per_pack: 1, is_active: true };
const batch: any = { id: "b1", product_id: "p1", batch_no: "B1", expiry_date: "2030-01-01", stock_qty: 10, mrp: 118, selling_rate: 118, purchase_rate: 60 };

describe("GST picked on a sales line", () => {
  beforeEach(() => posCartService.resetCart());

  it("bills the line at that rate and leaves the product's own alone", () => {
    const { line } = posCartService.addProductToCart(product, batch, 1);
    const before = posCartService.getTotals().total_tax;

    posCartService.updateLineGst(line.id, 5);

    const [billed] = posCartService.getLines();
    expect(lineGst(billed)).toBe(5);
    expect(billed.product.gst_percent).toBe(18);
    expect(billed.calculated.total_tax).toBeLessThan(before);
    expect(posCartService.getTotals().total_tax).toBe(billed.calculated.total_tax);
  });
});
