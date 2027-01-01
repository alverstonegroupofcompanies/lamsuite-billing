/**
 * Margin is measured on the selling rate with GST removed, the same way the
 * billing app shows it on a batch.
 */
const exTax = (sellingRate: number, taxPercent: number, inclusive: boolean) =>
  sellingRate / (inclusive ? 1 + Math.max(0, taxPercent || 0) / 100 : 1);

export function purchaseRateFromMargin(
  sellingRate: number,
  marginPercent: number,
  taxPercent: number,
  inclusive: boolean
): number | null {
  if (!(sellingRate > 0) || !(marginPercent >= 0 && marginPercent < 100)) return null;
  return Math.round(exTax(sellingRate, taxPercent, inclusive) * (1 - marginPercent / 100) * 100) / 100;
}

export function marginFromPurchaseRate(
  sellingRate: number,
  purchaseRate: number,
  taxPercent: number,
  inclusive: boolean
): number | null {
  if (!(sellingRate > 0) || !(purchaseRate > 0)) return null;
  const sell = exTax(sellingRate, taxPercent, inclusive);
  return Math.round(((sell - purchaseRate) / sell) * 1000) / 10;
}
