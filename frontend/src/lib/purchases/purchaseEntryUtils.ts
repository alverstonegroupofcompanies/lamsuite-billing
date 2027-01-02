/**
 * Utilities for Purchase Inward Entry:
 * - Expiry date parsing & validation (MMYY, MM/YY, YYYY-MM)
 * - Quantity & Free goods shorthand parsing (10+2, 2+5)
 * - Margin calculations and surge warnings
 */

export interface ParsedExpiryResult {
  isoDate: string; // e.g. 2028-05-31
  display: string; // e.g. 05/28
  isExpired: boolean;
  isNearExpiry: boolean;
  isValid: boolean;
  error?: string;
}

/**
 * Parses user typed expiry input into standardized last-day-of-month ISO date
 * Supported formats: MMYY (0528), MM/YY (05/28), MM-YY, YYYY-MM, YYYY-MM-DD
 */
export function parseExpiryInput(input: string, referenceDate = new Date()): ParsedExpiryResult {
  const clean = input.trim().replace(/\s+/g, "");
  if (!clean) {
    return { isoDate: "", display: "", isExpired: false, isNearExpiry: false, isValid: false };
  }

  let month = 0;
  let year = 0;

  // Case 1: 4 digits MMYY e.g. 0528 or 1227
  const mmyyMatch = clean.match(/^(\d{2})(\d{2})$/);
  // Case 2: 3 digits MYY e.g. 528 (May 2028)
  const myyMatch = clean.match(/^(\d{1})(\d{2})$/);
  // Case 3: MM/YY or MM-YY or MM.YY
  const mmyySlashMatch = clean.match(/^(\d{1,2})[/\-.](\d{2,4})$/);
  // Case 4: YYYY-MM or YYYY-MM-DD
  const yyyymmMatch = clean.match(/^(\d{4})[/\-.](\d{1,2})(?:[/\-.](\d{1,2}))?$/);

  if (mmyyMatch) {
    month = parseInt(mmyyMatch[1], 10);
    year = 2000 + parseInt(mmyyMatch[2], 10);
  } else if (myyMatch) {
    month = parseInt(myyMatch[1], 10);
    year = 2000 + parseInt(myyMatch[2], 10);
  } else if (mmyySlashMatch) {
    month = parseInt(mmyySlashMatch[1], 10);
    const yr = parseInt(mmyySlashMatch[2], 10);
    year = yr < 100 ? 2000 + yr : yr;
  } else if (yyyymmMatch) {
    year = parseInt(yyyymmMatch[1], 10);
    month = parseInt(yyyymmMatch[2], 10);
  } else {
    return {
      isoDate: clean,
      display: clean,
      isExpired: false,
      isNearExpiry: false,
      isValid: false,
      error: "Invalid expiry format (use MM/YY)",
    };
  }

  if (month < 1 || month > 12) {
    return {
      isoDate: clean,
      display: clean,
      isExpired: false,
      isNearExpiry: false,
      isValid: false,
      error: "Month must be between 01 and 12",
    };
  }

  // Get last day of that month
  const lastDay = new Date(year, month, 0).getDate();
  const padMonth = String(month).padStart(2, "0");
  const padDay = String(lastDay).padStart(2, "0");
  const isoDate = `${year}-${padMonth}-${padDay}`;
  const displayYearShort = String(year).slice(-2);
  const display = `${padMonth}/${displayYearShort}`;

  // Evaluate expiry status against reference date
  const expiryTimestamp = new Date(year, month - 1, lastDay, 23, 59, 59).getTime();
  const currentTimestamp = referenceDate.getTime();
  const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;

  const isExpired = expiryTimestamp < currentTimestamp;
  const isNearExpiry = !isExpired && expiryTimestamp < currentTimestamp + ninetyDaysMs;

  return {
    isoDate,
    display,
    isExpired,
    isNearExpiry,
    isValid: true,
  };
}

/**
 * Parses quantity strings supporting multiple shorthand forms:
 * - "10+2" -> 10 billed packs + 2 free packs
 * - "2+5" -> 2 packs + 5 loose units (when allowLoose is true)
 * - "15" -> 15 packs
 */
export function parseQuantityEntry(
  raw: string,
  allowLoose = true
): {
  packs: number;
  loose: number;
  free: number;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { packs: 1, loose: 0, free: 0 };
  }

  // Check "10+2" or "10 + 2" pattern
  const plusMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)$/);
  if (plusMatch) {
    const first = parseFloat(plusMatch[1]) || 0;
    const second = parseFloat(plusMatch[2]) || 0;

    // Convention in pharmacy wholesale: if second number is small and first >= 5, it's typically free scheme (e.g. 10+2 free)
    // But if second number is explicitly entered, we can allow loose or free
    if (allowLoose && second > 0 && second <= 10 && first <= 10) {
      // e.g. 2+5 means 2 packs + 5 loose
      return { packs: first, loose: second, free: 0 };
    }
    // Otherwise e.g. 10+2 or 50+5 is billed + free
    return { packs: first, loose: 0, free: second };
  }

  const num = parseFloat(trimmed);
  return {
    packs: isNaN(num) ? 1 : Math.max(0, num),
    loose: 0,
    free: 0,
  };
}

/**
 * Margin of a purchase line. Both rates are for the same sale unit — the pack/strip the
 * counter sells. The purchase rate (PTR) is always GST-exclusive; the selling rate follows the
 * store's sales tax mode, so when it is GST-inclusive it is de-grossed before the comparison
 * (PUR-04).
 */
export function calculateLineMargin(
  purchaseRate: number,
  sellingRate: number,
  taxPercent = 0,
  sellTaxInclusive = true
): {
  marginPercent: number;
  isNegative: boolean;
  effectiveUnitCost: number;
} {
  const cost = Math.max(0, purchaseRate || 0);
  const taxMultiplier = sellTaxInclusive ? 1 + Math.max(0, taxPercent || 0) / 100 : 1;
  const exTaxSellingRate = Math.max(0, sellingRate || 0) / taxMultiplier;

  if (exTaxSellingRate <= 0 || cost <= 0) {
    return { marginPercent: 0, isNegative: false, effectiveUnitCost: Math.round(cost * 100) / 100 };
  }

  const margin = Math.round(((exTaxSellingRate - cost) / exTaxSellingRate) * 1000) / 10;
  const isNegative = exTaxSellingRate < cost - 0.01;

  return {
    marginPercent: margin,
    isNegative,
    effectiveUnitCost: Math.round(cost * 100) / 100,
  };
}

/**
 * The purchase rate that leaves `marginPercent` on the ex-GST selling rate: the inverse of
 * calculateLineMargin. Null when there is nothing to work from.
 */
export function purchaseRateFromMargin(
  sellingRate: number,
  marginPercent: number,
  taxPercent = 0,
  sellTaxInclusive = true
): number | null {
  if (!(sellingRate > 0) || !(marginPercent >= 0 && marginPercent < 100)) return null;
  const taxMultiplier = sellTaxInclusive ? 1 + Math.max(0, taxPercent || 0) / 100 : 1;
  return Math.round((sellingRate / taxMultiplier) * (1 - marginPercent / 100) * 100) / 100;
}

/**
 * Validates an HSN/SAC code. Statutory GST rules use 4, 6 or 8 digits.
 */
export function isValidHsn(hsn: string | null | undefined): boolean {
  const code = String(hsn || "").replace(/\D/g, "");
  return code.length === 4 || code.length === 6 || code.length === 8;
}

/**
 * Best-effort GST slab suggestion for an HSN code. Returns null when the
 * chapter is unknown so callers never overwrite a rate on a guess.
 */
export function suggestGstForHsn(hsn: string | null | undefined): number | null {
  const code = String(hsn || "").replace(/\D/g, "");
  if (code.length < 4) return null;
  const chapter = code.slice(0, 2);
  if (code.startsWith("3003") || code.startsWith("3004")) return 5;
  if (["04", "10", "11", "12", "19", "20", "21", "22"].includes(chapter)) return 5;
  if (Number(chapter) >= 50 && Number(chapter) <= 64) return 5;
  if (chapter === "30") return 5;
  if (["84", "85", "90"].includes(chapter)) return 18;
  return null;
}

/**
 * Sets one field on a purchase line. The selling rate follows the MRP while it is blank or still
 * equal to it; a rate that differs was chosen, and stays.
 */
export function setLineField<T extends { mrp?: number; selling_rate?: number }>(
  line: T,
  field: keyof T,
  value: unknown
): T {
  const next = { ...line, [field]: value };
  if (field === "mrp" && (!line.selling_rate || line.selling_rate === line.mrp)) {
    next.selling_rate = next.mrp;
  }
  return next;
}
