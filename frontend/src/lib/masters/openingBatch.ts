import { formatExpiryDisplay } from "../billing/unitConversion";
import { parseExpiryInput } from "../purchases/purchaseEntryUtils";

/** The batch typed into the product form: what is printed on the pack, and how many are on the shelf. */
export interface OpeningBatchInput {
  batchNo: string;
  expiry: string;
  packs: string;
}

export const EMPTY_OPENING_BATCH: OpeningBatchInput = { batchNo: "", expiry: "", packs: "" };

export interface OpeningBatchProduct {
  mrp?: number;
  sel_rate?: number;
  ptr?: number;
  units_per_pack?: number;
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

/** Null when the section was left alone; an error when it was only half filled. */
export function readOpeningBatch(
  input: OpeningBatchInput,
  product: OpeningBatchProduct,
  existingBatchNos: string[] = [],
): { payload: OpeningBatchPayload } | { error: string } | null {
  const batchNo = input.batchNo.trim().toUpperCase();
  if (!batchNo && !input.expiry.trim() && !input.packs.trim()) return null;

  if (!batchNo) return { error: "Type the batch number, or clear the batch fields." };
  if (existingBatchNos.some((no) => no.toUpperCase() === batchNo)) {
    return { error: `This product already has batch ${batchNo}.` };
  }
  const expiry = parseExpiryInput(input.expiry);
  if (!expiry.isValid) return { error: "Type the batch expiry from the pack as MM/YY." };
  if (expiry.isExpired) return { error: `Expiry ${formatExpiryDisplay(expiry.isoDate)} is already past.` };
  const packs = Number(input.packs);
  if (!(packs > 0)) return { error: "Type how many packs of this batch are in stock." };
  const mrp = Number(product.mrp) || 0;
  if (!(mrp > 0)) return { error: "Type the MRP before adding a batch." };

  const unitsPerPack = Number(product.units_per_pack) || 1;
  const ptr = Number(product.ptr) || 0;
  return {
    payload: {
      batch_no: batchNo,
      expiry_date: expiry.isoDate,
      // Stock is counted in single units on the server.
      stock_qty: Math.round(packs * unitsPerPack),
      units_per_pack: unitsPerPack,
      mrp,
      selling_rate: Number(product.sel_rate) || mrp,
      ...(ptr > 0 ? { purchase_rate: ptr } : {}),
    },
  };
}
