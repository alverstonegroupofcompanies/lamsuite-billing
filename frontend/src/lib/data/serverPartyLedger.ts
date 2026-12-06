import { apiRequest, type ApiRequestOptions } from "./transport";

/**
 * T3.3 / ONL-001 — a party's ledger statement, read from the store that keeps it.
 *
 * The till used to build this book out of its own copies of bills, receipts, purchases and its own
 * ledger entries, so each counter printed the part of the account it happened to hold and ran its own
 * running balance. The store already works that statement out for its reports; this door hands the
 * same rows to the counter, with the balance the party was opened with in front of them and the
 * account's own figure beside it. Nothing here names a store: the counter's token is the store, and
 * another branch's party has no ledger to read.
 */

export interface PartyLedgerReadDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
}

export interface PartyLedgerRow {
  date: string;
  type: string;
  docNumber: string;
  debit: number;
  credit: number;
  runningBalance: number;
}

export interface PartyLedgerStatement {
  openingBalance: number;
  closingBalance: number;
  rows: PartyLedgerRow[];
}

const money = (value: unknown): number => Math.round((Number(value) || 0) * 100) / 100;

/**
 * The statement as the store runs it, for a party named by its row id or by the external key the
 * till's directory holds. A store that will not answer throws; so does one that has no such party.
 */
export async function readPartyLedger(
  partyKey: string | number,
  deps: PartyLedgerReadDeps = {}
): Promise<PartyLedgerStatement> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: `/api/till/masters/parties/${encodeURIComponent(String(partyKey))}/ledger`,
    timeoutMs: deps.timeoutMs ?? 20000,
    fetchFn: deps.fetchFn,
    identity: deps.identity,
  });

  const body = response.body ?? {};
  const rows = Array.isArray(body.rows) ? (body.rows as Record<string, unknown>[]) : [];

  return {
    openingBalance: money(body.opening_balance),
    closingBalance: money(body.closing_balance),
    rows: rows.map((row) => ({
      date: String(row.date ?? ""),
      type: String(row.type ?? "Entry"),
      docNumber: String(row.doc_number ?? "—"),
      debit: money(row.debit),
      credit: money(row.credit),
      runningBalance: money(row.running_balance),
    })),
  };
}
