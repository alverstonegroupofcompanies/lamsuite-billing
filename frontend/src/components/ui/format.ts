/**
 * Indian number formatting for the UI: ₹1,23,456.00.
 *
 * Grouping is done by hand rather than with Intl "en-IN", so every WebView
 * (WebView2, WKWebView, WebKitGTK with whatever ICU the distro ships) shows
 * exactly the same text. Display only: tax and totals are computed elsewhere.
 */

const RUPEE = "₹";
const MINUS = "−";

/** "1234567" -> "12,34,567" (integer digits only). */
export function groupIndian(intDigits: string): string {
  if (intDigits.length <= 3) return intDigits;
  const last3 = intDigits.slice(-3);
  const rest = intDigits.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}`;
}

export interface NumberFormatOptions {
  /** Digits after the point. Default 2. */
  decimals?: number;
  /** Use the true minus sign (U+2212) for negatives. Default true. */
  typographicMinus?: boolean;
}

/** Format a number with Indian grouping: 123456.5 -> "1,23,456.50". */
export function formatIndian(value: number | string | null | undefined, options: NumberFormatOptions = {}): string {
  const { decimals = 2, typographicMinus = true } = options;
  const n = typeof value === "string" ? Number(value) : value;
  if (n === null || n === undefined || !Number.isFinite(n)) return "";
  const negative = n < 0;
  // Round half away from zero, avoiding binary drift (1.005 -> 1.01).
  const factor = 10 ** decimals;
  const rounded = Math.round((Math.abs(n) + Number.EPSILON) * factor) / factor;
  const [intPart, fracPart] = rounded.toFixed(decimals).split(".");
  const body = fracPart ? `${groupIndian(intPart)}.${fracPart}` : groupIndian(intPart);
  const isZero = rounded === 0;
  return negative && !isZero ? `${typographicMinus ? MINUS : "-"}${body}` : body;
}

/** Format as rupees: 123456 -> "₹1,23,456.00", -22.34 -> "−₹22.34". */
export function formatINR(value: number | string | null | undefined, options: NumberFormatOptions = {}): string {
  const text = formatIndian(value, options);
  if (!text) return "";
  if (text.startsWith(MINUS) || text.startsWith("-")) return `${text[0]}${RUPEE}${text.slice(1)}`;
  return `${RUPEE}${text}`;
}

/**
 * Parse what a person typed: accepts "1,23,456.50", "₹ 1,234", "−12" or "-12".
 * Returns null for empty or invalid text.
 */
export function parseIndian(text: string | null | undefined): number | null {
  if (text === null || text === undefined) return null;
  const cleaned = String(text).replace(/[₹,\s]/g, "").replace(MINUS, "-");
  if (cleaned === "" || cleaned === "-" || cleaned === ".") return null;
  if (!/^-?\d*\.?\d*$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}
