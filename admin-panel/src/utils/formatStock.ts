/**
 * Stock is held in base units (tablets). A counter reads it as strips.tablets: in a strip of
 * 15, 145 tablets is "9.10" and 150 is "10". The part after the dot is a count, not a fraction.
 */
export function formatStock(qty: number | string | null | undefined, unitsPerPack?: number | null): string {
  const total = Number(qty) || 0;
  const pack = Number(unitsPerPack) || 1;
  if (pack <= 1) return String(total);

  const units = Math.round(Math.abs(total));
  const loose = units % pack;
  const packs = (units - loose) / pack;
  const sign = total < 0 && units > 0 ? "-" : "";

  return loose === 0 ? `${sign}${packs}` : `${sign}${packs}.${loose}`;
}
