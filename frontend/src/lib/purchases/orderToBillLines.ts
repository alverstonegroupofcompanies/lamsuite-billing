import type { ProductItem } from "../masters/productsStore";
import type { PurchaseLineItemInput } from "./purchaseService";
import type { POLineItemInput } from "./purchaseOrderService";

/**
 * The lines an inward bill opens with when it receives a purchase order. An order counts packs and
 * names no pack size, so the size, the prices and the units come from the product itself: without
 * them ten strips of fifteen arrive as ten tablets. Batch and expiry are the box's, so stay blank.
 */
export function orderToBillLines(items: POLineItemInput[], products: ProductItem[]): PurchaseLineItemInput[] {
  const byId = new Map(products.map((p) => [String(p.id), p]));

  return items
    .filter((it) => (it.ordered_qty || 0) > (it.received_qty || 0))
    .map((it) => {
      const product = byId.get(String(it.product_id));
      return {
        product_id: it.product_id,
        product_name: it.product_name,
        hsn_code: it.hsn_code || product?.hsn_sac_code,
        batch_no: "",
        expiry_date: "",
        pack_qty: (it.ordered_qty || 0) - (it.received_qty || 0),
        units_per_pack: product?.units_per_pack || 1,
        unit_name: product?.unit_name,
        sub_unit_name: product?.sub_unit_name,
        mrp: product?.mrp || 0,
        selling_rate: product?.sel_rate || product?.mrp || 0,
        purchase_rate: it.purchase_rate,
        gst_percent: it.gst_percent,
      };
    });
}
