import { resolveBatchUnitsPerPack, type ProductItem, type ProductBatch } from "../masters/productsStore";
import { normalizePackLoose } from "./unitConversion";
import { companySettingsService } from "../settings/companySettingsService";

export interface QuantityEntry {
  qty: number;
  loose: number;
  query: string;
}

/**
 * The quantity typed ahead of a product in the billing search box:
 * "3*dolo" is 3 packs, "4L*dolo" 4 loose, "2+4*dolo" 2 packs and 4 loose.
 * With nothing in front it is 1 pack. "x" works in place of "*".
 */
export function parseBillingEntry(input: string): QuantityEntry {
  const text = input.trim();
  const looseOnly = text.match(/^(\d+)\s*[lL]\s*[*xX]\s*(.+)$/);
  const both = text.match(/^(\d+)\s*\+\s*(\d+)\s*[lL]?\s*[*xX]\s*(.+)$/);
  const packs = text.match(/^(\d+(?:\.\d+)?)\s*[*xX]\s*(.+)$/);

  const [qty, loose, query] = looseOnly
    ? [0, Number(looseOnly[1]), looseOnly[2]]
    : both
    ? [Number(both[1]), Number(both[2]), both[3]]
    : packs
    ? [Number(packs[1]), 0, packs[2]]
    : [0, 0, ""];

  if ((qty > 0 || loose > 0) && query.trim()) {
    return { qty, loose, query: query.trim() };
  }
  return { qty: 1, loose: 0, query: text };
}

export function canSellLoose(product: ProductItem): boolean {
  const unitsPerPack = Number(product.units_per_pack) || 1;
  return unitsPerPack > 1 && (product.allow_loose_sale ?? true);
}

/** Billed by the loose unit: the product's own choice, else the store setting. */
export function isLooseOnly(product: ProductItem): boolean {
  if (!canSellLoose(product)) return false;
  return product.loose_only ?? Boolean(companySettingsService.getSettings().sell_loose_only);
}

/**
 * The typed quantity against a batch: loose units that fill a pack become a pack.
 * A loose-only product counts everything in loose units and never makes packs, so
 * "10*" is ten tablets; "2+4*" still names two packs and four.
 */
export function billQuantity(product: ProductItem, batch: ProductBatch, qty: number, loose: number) {
  if (isLooseOnly(product)) {
    const units = qty && loose ? qty * resolveBatchUnitsPerPack(product, batch) + loose : qty + loose;
    return { packs: 0, loose: units };
  }
  if (!loose) return { packs: qty, loose: 0 };
  const result = normalizePackLoose(qty, loose, resolveBatchUnitsPerPack(product, batch));
  return { packs: result.packs, loose: result.loose };
}

/** "2", "4 loose" or "2 + 4 loose". */
export function quantityText(packs: number, loose: number): string {
  if (!loose) return String(packs);
  return packs ? `${packs} + ${loose} loose` : `${loose} loose`;
}
