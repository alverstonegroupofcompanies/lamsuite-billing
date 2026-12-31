/**
 * The rate to print on a credit note filed earlier. Older notes hold the strip's price against a
 * tablet count, so there the rate is read off the amount. Such a rate is out by at least the pack
 * size; GST added on top or a discount never puts it half as much again above the line.
 */
export function creditNotePrintRate(line: {
  qty?: number;
  loose_qty?: number;
  unit_price: number;
  total_amount: number;
  discount_amount?: number;
}): number {
  const qty = Number(line.qty);
  if (!(qty > 0) || Number(line.loose_qty)) return line.unit_price;
  const charged = Number(line.total_amount) + Number(line.discount_amount || 0);
  return line.unit_price * qty > charged * 1.5
    ? Math.round((line.total_amount / qty) * 100) / 100
    : line.unit_price;
}
