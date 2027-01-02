/** The GST rates every entry field offers. */
export const GST_SLABS = [0, 5, 18, 40];

/** Rate a blank new item starts on. */
export const DEFAULT_GST = 5;

/**
 * The slabs plus the record's own rate when it is not one of them (an older 12% or 28% item), so
 * opening a record never changes its tax.
 */
export function gstOptions(current?: number | string | null): number[] {
  const rate = Number(current);
  if (current === "" || current === null || current === undefined || !Number.isFinite(rate)) return GST_SLABS;
  return GST_SLABS.includes(rate) ? GST_SLABS : [...GST_SLABS, rate].sort((a, b) => a - b);
}
