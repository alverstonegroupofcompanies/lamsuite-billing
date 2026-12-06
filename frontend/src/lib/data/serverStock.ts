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
