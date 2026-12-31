import { memoryCache } from "./memoryCache";

/**
 * After this till writes, the master and stock answers it holds are wrong: a
 * bill, a return or an adjustment moves batches, product totals and balances.
 *
 * Every write drops them unless its door is listed here, so a new endpoint is
 * fresh by default. These are listed because they change no master or stock row,
 * and some (drafts) are written every few seconds while a bill is typed.
 */
const CHANGES_NOTHING_HELD = [
  /^\/api\/drafts(\/|$)/,
  /^\/api\/held-bills(\/|$)/,
  /^\/api\/counter\//,
  /^\/api\/broadcasting\//,
  /^\/api\/invoices\/[^/]+\/unlock$/,
  /^\/api\/expenses(\/|$)/,
  /^\/api\/purchase-orders(\/|$)/,
  /^\/api\/coupons\/validate$/,
];

export function dropStaleAfterWrite(path: string): void {
  if (CHANGES_NOTHING_HELD.some((door) => door.test(path))) return;
  memoryCache.dropTag("masters");
  memoryCache.dropTag("stock");
}
