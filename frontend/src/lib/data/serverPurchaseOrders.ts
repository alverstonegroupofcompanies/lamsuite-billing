import { apiRequest, type ApiRequestOptions } from "./transport";

/**
 * T3.4 / ONL-001 — the order book, read from the store that numbers it.
 *
 * The till kept its own `purchase_orders` rows and showed them when the store did not answer, so an
 * order raised at another counter was missing here, a receipt the store recorded next to it never
 * arrived, and the machine's copy could outlive the book. One door, and nothing sent names a store:
 * the counter's token is the store (R12).
 */

export interface PurchaseOrderReadDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
}

/**
 * The store's orders and requisitions, newest first. The door answers the whole book at once
 * (`limit 500`), so there is nothing to page. A store that will not answer throws — an order book
 * nobody read is not a store with no orders in it.
 */
export async function listStorePurchaseOrders(
  query: { search?: string } = {},
  deps: PurchaseOrderReadDeps = {}
): Promise<Record<string, any>[]> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/purchase-orders",
    query: { search: query.search?.trim() || undefined },
    timeoutMs: deps.timeoutMs ?? 15000,
    fetchFn: deps.fetchFn,
    identity: deps.identity,
  });

  const rows = response.body?.data;

  return Array.isArray(rows) ? (rows as Record<string, any>[]) : [];
}
