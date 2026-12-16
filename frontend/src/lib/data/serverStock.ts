import { apiRequest, type ApiRequestOptions } from "./transport";

/**
 * ONL-001 / T3.5 — the transfer book lives on the store.
 *
 * The store keeps quantities only: what moved, on which batch, and how much of
 * it arrived. A till listing transfers reads this door; it never keeps a ledger
 * of transfers of its own.
 */

export interface StockReadDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
}

export type ServerStockTransferRow = Record<string, unknown>;

export async function listStockTransfers(deps: StockReadDeps = {}): Promise<ServerStockTransferRow[]> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/stock/transfers",
    query: { direction: "all" },
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  const rows = response.body?.data;
  return Array.isArray(rows) ? (rows as ServerStockTransferRow[]) : [];
}

/** One movement in the store's stock ledger (T3.5). */
export interface StockLedgerEntry {
  id: number | string;
  created_at?: string | null;
  product_name?: string;
  event_type: string;
  qty_delta: number;
  balance_after?: number | null;
  reference_type?: string | null;
  reference_id?: string | number | null;
  reference_number?: string | null;
}

export async function listStockLedger(deps: StockReadDeps = {}): Promise<StockLedgerEntry[]> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/reports/stock-ledger",
    query: { limit: 200 },
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  const entries = response.body?.entries;
  return Array.isArray(entries) ? (entries as StockLedgerEntry[]) : [];
}
