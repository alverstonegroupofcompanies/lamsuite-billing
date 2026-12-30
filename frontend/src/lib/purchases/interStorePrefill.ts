import type { InterStorePurchasePayload } from "../sales/interStoreInboxService";
import type { PurchaseLineItemInput } from "./purchaseService";

/**
 * IST-009/010: turns the server-built purchase payload into what the normal
 * purchase entry screen already understands. Pure — no store, no network — so
 * the numbers on screen are exactly the numbers the server priced.
 */

const num = (value: unknown, fallback = 0): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const text = (value: unknown): string | undefined => {
  if (value === null || value === undefined) return undefined;
  const s = String(value).trim();
  return s === "" ? undefined : s;
};

export function interStoreLineToInput(raw: Record<string, unknown>): PurchaseLineItemInput {
  return {
    product_id: String(raw.product_id ?? ""),
    product_name: String(raw.product_name ?? ""),
    hsn_code: text(raw.hsn_code),
    unit_name: text(raw.unit_name),
    sub_unit_name: text(raw.sub_unit_name),
    // A seller line without a batch is booked as NO BATCH; the buyer renames it later.
    batch_no: text(raw.batch_no) ?? "NO BATCH",
    mfg_date: text(raw.mfg_date),
    expiry_date: String(raw.expiry_date ?? ""),
    pack_qty: num(raw.pack_qty),
    loose_qty: num(raw.loose_qty),
    free_qty: num(raw.free_qty),
    free_loose_qty: num(raw.free_loose_qty),
    units_per_pack: Math.max(1, Math.round(num(raw.units_per_pack, 1))),
    purchase_rate: num(raw.purchase_rate),
    discount_type: raw.discount_type === "amount" ? "amount" : "percent",
    discount_percent: num(raw.discount_percent),
    discount_amount: num(raw.discount_amount),
    mrp: num(raw.mrp),
    selling_rate: num(raw.selling_rate),
    gst_percent: num(raw.gst_percent),
    cess_percent: num(raw.cess_percent),
  };
}

/** Where the sell rate of a converted bill comes from. The buyer is asked once. */
export type InterStoreSellRateChoice = "own" | "mrp" | "manual";

/**
 * "own" keeps the rates the server sent (this store's product sell rate), "mrp"
 * takes each line's MRP, "manual" clears them for the operator to type.
 * `ownRates` are the server's rates in line order, so a second choice can undo the first.
 */
export function applySellRateChoice(
  lines: PurchaseLineItemInput[],
  choice: InterStoreSellRateChoice,
  ownRates: number[]
): PurchaseLineItemInput[] {
  return lines.map((line, i) => {
    const own = ownRates[i] ?? line.selling_rate ?? 0;
    const selling_rate = choice === "manual" ? 0 : choice === "mrp" ? line.mrp || own : own;
    return { ...line, selling_rate };
  });
}

export interface InterStoreTotalsCheck {
  /** The converted bill equals the sales invoice to the paisa. */
  matches: boolean;
  /** Buyer minus seller, in whole paise (positive = buyer's bill is higher). */
  diffPaise: number;
  /** Beyond the pair's tolerance — posting needs a recorded reason. */
  reasonRequired: boolean;
  message: string;
}

const toPaise = (rupees: number): number => Math.round((rupees + Number.EPSILON) * 100);

export function checkInterStoreTotals(
  sellerGrandTotal: number,
  buyerGrandTotal: number,
  tolerancePaise: number
): InterStoreTotalsCheck {
  const diffPaise = toPaise(buyerGrandTotal) - toPaise(sellerGrandTotal);
  const matches = diffPaise === 0;
  const reasonRequired = Math.abs(diffPaise) > Math.max(0, tolerancePaise);
  const rupees = (Math.abs(diffPaise) / 100).toFixed(2);

  return {
    matches,
    diffPaise,
    reasonRequired,
    message: matches
      ? "Matches the sales invoice"
      : diffPaise > 0
        ? `₹${rupees} more than the sales invoice`
        : `₹${rupees} less than the sales invoice`,
  };
}

export interface InterStoreEntrySeed {
  documentId: number;
  supplierId: string;
  invoiceNumber: string;
  invoiceDate: string | null;
  placeOfSupply: string | null;
  isInterstate: boolean;
  lines: PurchaseLineItemInput[];
  charges: Array<Record<string, unknown>>;
  sellerGrandTotal: number;
  tolerancePaise: number;
  missingChargeHeads: string[];
  unmappedCount: number;
}

export function seedFromPayload(payload: InterStorePurchasePayload): InterStoreEntrySeed {
  return {
    documentId: payload.document_id,
    supplierId: String(payload.supplier?.id ?? ""),
    invoiceNumber: payload.invoice_number,
    invoiceDate: payload.invoice_date,
    placeOfSupply: payload.place_of_supply,
    isInterstate: Boolean(payload.buyer_preview?.is_interstate),
    lines: payload.lines.map(interStoreLineToInput),
    charges: payload.charges,
    sellerGrandTotal: payload.seller_totals.grand_total,
    tolerancePaise: payload.mismatch_tolerance_paise,
    missingChargeHeads: payload.missing_charge_heads,
    unmappedCount: payload.unmapped_lines.length,
  };
}
