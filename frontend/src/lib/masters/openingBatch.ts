import { formatExpiryDisplay } from "../billing/unitConversion";
import { calculateLineMargin, parseExpiryInput, purchaseRateFromMargin } from "../purchases/purchaseEntryUtils";

/** The batch typed into the product form: what is printed on the pack, and how much is on the shelf. */
export interface OpeningBatchInput {
  batchNo: string;
  expiry: string;
  packs: string;
  /** Single units outside a full pack; only asked for when a pack holds more than one. */
  loose: string;
  /** Null until typed: the rate then follows the product's cost, or the margin. */
  purchaseRate: string | null;
  /** Null until typed. A typed margin works out the purchase rate. */
  margin: string | null;
}

export const EMPTY_OPENING_BATCH: OpeningBatchInput = { batchNo: "", expiry: "", packs: "", loose: "", purchaseRate: null, margin: null };

export interface OpeningBatchProduct {
  mrp?: number;
  sel_rate?: number;
  ptr?: number;
  units_per_pack?: number;
  gst_percent?: number;
}

export interface OpeningBatchPricing {
  defaultMargin?: number;
  mrpIncludesTax?: boolean;
}

export interface OpeningBatchPayload {
  batch_no: string;
  expiry_date: string;
  stock_qty: number;
  units_per_pack: number;
  mrp: number;
  selling_rate: number;
  purchase_rate?: number;
}

/**
 * What the purchase rate and margin boxes show, and the rate that is saved. A typed
 * rate wins, then a typed margin, then the product's own cost, then the store's margin.
 */
export function openingBatchRate(
  input: OpeningBatchInput,
  product: OpeningBatchProduct,
  { defaultMargin = 0, mrpIncludesTax = true }: OpeningBatchPricing = {},
): { rate: string; margin: string } {
  const selling = Number(product.sel_rate) || Number(product.mrp) || 0;
  const gst = Number(product.gst_percent) || 0;
  const ptr = Number(product.ptr) || 0;
  const margin =
    input.purchaseRate !== null
      ? null
      : input.margin ?? (ptr > 0 || !(defaultMargin > 0) ? null : String(defaultMargin));

  if (margin !== null) {
    const rate = margin.trim() ? purchaseRateFromMargin(selling, Number(margin), gst, mrpIncludesTax) : null;
    return { rate: rate === null ? "" : String(rate), margin };
  }

  const rate = input.purchaseRate ?? (ptr > 0 ? String(ptr) : "");
  const derived =
    Number(rate) > 0 && selling > 0
      ? String(calculateLineMargin(Number(rate), selling, gst, mrpIncludesTax).marginPercent)
      : "";
  return { rate, margin: derived };
}

/** Null when the section was left alone; an error when it was only half filled. */
export function readOpeningBatch(
  input: OpeningBatchInput,
  product: OpeningBatchProduct,
  existingBatchNos: string[] = [],
  pricing: OpeningBatchPricing = {},
): { payload: OpeningBatchPayload } | { error: string } | null {
  const batchNo = input.batchNo.trim().toUpperCase();
  const unitsPerPack = Number(product.units_per_pack) || 1;
  // Ignored for a single-unit pack, where the field is not on screen.
  const looseText = unitsPerPack > 1 ? input.loose.trim() : "";
  if (!batchNo && !input.expiry.trim() && !input.packs.trim() && !looseText) return null;

  if (!batchNo) return { error: "Type the batch number, or clear the batch fields." };
  if (existingBatchNos.some((no) => no.toUpperCase() === batchNo)) {
    return { error: `This product already has batch ${batchNo}.` };
  }
  const expiry = parseExpiryInput(input.expiry);
  if (!expiry.isValid) return { error: "Type the batch expiry from the pack as MM/YY." };
  if (expiry.isExpired) return { error: `Expiry ${formatExpiryDisplay(expiry.isoDate)} is already past.` };
  const packs = Number(input.packs);
  const loose = Number(looseText);
  if (!(loose >= 0) || !Number.isInteger(loose)) return { error: "Loose stock must be a whole number." };
  // Stock is counted in single units on the server.
  const units = Math.round(packs * unitsPerPack) + loose;
  if (!(packs >= 0) || !(units > 0)) return { error: "Type how much of this batch is in stock." };
  const mrp = Number(product.mrp) || 0;
  if (!(mrp > 0)) return { error: "Type the MRP before adding a batch." };

  if (input.purchaseRate === null && input.margin && !(Number(input.margin) >= 0 && Number(input.margin) < 100)) {
    return { error: "Margin must be 0 or more and below 100%." };
  }
  const rate = Number(openingBatchRate(input, product, pricing).rate) || 0;
  if (rate < 0) return { error: "Purchase rate cannot be negative." };

  return {
    payload: {
      batch_no: batchNo,
      expiry_date: expiry.isoDate,
      stock_qty: units,
      units_per_pack: unitsPerPack,
      mrp,
      selling_rate: Number(product.sel_rate) || mrp,
      ...(rate > 0 ? { purchase_rate: rate } : {}),
    },
  };
}
