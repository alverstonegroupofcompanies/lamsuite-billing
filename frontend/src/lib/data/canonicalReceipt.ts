import type { ServerDocument } from "./types";

/**
 * T3.6 — what the receipt prints is what the server committed.
 *
 * The screen used to preview a number and totals of its own; the receipt is
 * built from the saved document instead, so a renumbered bill, a server tax
 * calculation or a changed stock figure is never contradicted by the paper.
 */
export interface CanonicalReceiptItem {
  name: string | null;
  qty: number;
  unitPrice: number | null;
}

export interface CanonicalStockEffect {
  productId: string | number | null;
  batchId: string | number | null;
  batchNo: string | null;
  remainingStock: number | null;
}

export interface CanonicalReceipt {
  kind: string;
  number: string | null;
  grandTotal: number;
  taxTotal: number;
  discountTotal: number;
  roundOff: number;
  items: CanonicalReceiptItem[];
  stockEffect: CanonicalStockEffect[];
}

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
}

function optionalNum(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function receiptFromServerDocument(document: ServerDocument): CanonicalReceipt {
  const raw = document.raw ?? {};
  const items = Array.isArray(raw.items) ? (raw.items as Record<string, unknown>[]) : [];

  return {
    kind: String(document.kind ?? raw.kind ?? ""),
    number: document.number,
    grandTotal: num(raw.grand_total ?? raw.total),
    taxTotal: num(raw.tax_total ?? raw.tax_amount),
    discountTotal: num(raw.discount_total ?? raw.discount_amount),
    roundOff: num(raw.round_off),
    items: items.map((line) => ({
      name:
        (typeof line.product_name === "string" && line.product_name) ||
        (typeof line.name === "string" && line.name) ||
        null,
      qty: num(line.qty ?? line.quantity),
      unitPrice: optionalNum(line.unit_price ?? line.rate),
    })),
    stockEffect: (document.stockEffect ?? []).map((effect) => ({
      productId: idOf(effect.product_id ?? effect.productId),
      batchId: idOf(effect.batch_id ?? effect.batchId),
      batchNo: typeof (effect.batch_no ?? effect.batchNo) === "string" ? String(effect.batch_no ?? effect.batchNo) : null,
      remainingStock: optionalNum(effect.remaining_stock ?? effect.remainingStock),
    })),
  };
}

function idOf(value: unknown): string | number | null {
  return typeof value === "string" || typeof value === "number" ? value : null;
}

/** A receipt with no number was not filed; the screen must not print it as one. */
export function assertReceiptIsFiled(receipt: CanonicalReceipt): void {
  if (!receipt.number) {
    throw new Error("The saved document carries no number; refusing to render a receipt.");
  }
}
