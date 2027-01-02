import type { ProductItem } from "./productsStore";

export type ProductCellField = "name" | "barcode" | "hsn_sac_code" | "mrp" | "sel_rate" | "gst_percent" | "location";

export type ProductCellChange = { changes: Partial<ProductItem> } | { error: string };

/** What a value typed into one cell of the products sheet changes, or why it cannot. */
export function productCellChange(product: ProductItem, field: ProductCellField, text: string): ProductCellChange {
  const typed = text.trim();

  if (field === "location") {
    const [rack = "", ...rest] = typed.split("/");
    return { changes: { rack_location: rack.trim(), shelf_location: rest.join("/").trim() } };
  }
  if (field === "name" || field === "barcode") {
    if (!typed) return { error: `${field === "name" ? "Product name" : "Barcode"} cannot be empty` };
    return { changes: { [field]: typed } };
  }
  if (field === "hsn_sac_code") return { changes: { hsn_sac_code: typed } };

  const value = Number(typed);
  if (!typed || !Number.isFinite(value) || value < 0) return { error: `"${text}" is not a valid amount` };
  const mrp = field === "mrp" ? value : Number(product.mrp) || 0;
  const rate = field === "sel_rate" ? value : Number(product.sel_rate) || 0;
  if (field !== "gst_percent" && mrp > 0 && rate > mrp) return { error: "Selling rate cannot be above the MRP" };
  return { changes: { [field]: value } };
}
