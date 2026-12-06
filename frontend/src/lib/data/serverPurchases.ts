import { apiRequest, ServerRefusal, type ApiRequestOptions } from "./transport";

/**
 * T3.4 / ONL-001 — the inward book, read from the store that keeps it.
 *
 * The purchase screen listed the bills typed on its own machine and merged the store's newest 200
 * under them, so a bill entered at another counter could be missed or duplicated and a rate hint
 * came from whichever bills this till happened to remember. Every read here goes to the store's own
 * purchase doors, and nothing sent names a store: the counter's token is the store (R12).
 */

export interface PurchaseReadDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
}

export interface PurchaseListQuery {
  /** The store keeps supplier bills and debit notes in one table and separates them by `module`. */
  module?: "purchases" | "purchase_returns";
  search?: string;
  supplierId?: string | number;
  status?: string;
  pageSize?: number;
}

function queryParams(query: PurchaseListQuery): Record<string, string | undefined> {
  return {
    module: query.module ?? "purchases",
    search: query.search?.trim() || undefined,
    supplier_id: query.supplierId === undefined || query.supplierId === "" ? undefined : String(query.supplierId),
    status: query.status && query.status !== "all" ? query.status : undefined,
    per_page: String(query.pageSize ?? 200),
  };
}

/**
 * The store's inward register, paged to the end. The register is one door, so a bill another counter
 * filed a minute ago is on this screen without anything being pulled down onto the machine.
 */
export async function listStorePurchases(
  query: PurchaseListQuery = {},
  deps: PurchaseReadDeps = {}
): Promise<Record<string, any>[]> {
  const rows: Record<string, any>[] = [];

  for (let page = 1; ; page += 1) {
    const response = await apiRequest<Record<string, unknown>>({
      method: "GET",
      path: "/api/purchases",
      query: { ...queryParams(query), page: String(page) },
      timeoutMs: deps.timeoutMs ?? 15000,
      fetchFn: deps.fetchFn,
      identity: deps.identity,
    });

    const body = response.body ?? {};
    const batch = Array.isArray(body.data) ? (body.data as Record<string, any>[]) : [];
    rows.push(...batch);

    const lastPage = Number(body.last_page ?? 1) || 1;
    // A door that answers without paging information gave everything it had; asking again would loop.
    if (batch.length === 0 || page >= lastPage) return rows;
  }
}

/** One inward bill by the key the till filed it under, or by the store's row id. Missing is `null`. */
export async function readStorePurchase(
  ref: string | number,
  deps: PurchaseReadDeps = {}
): Promise<Record<string, any> | null> {
  try {
    const response = await apiRequest<Record<string, unknown>>({
      method: "GET",
      path: `/api/purchases/${encodeURIComponent(String(ref))}`,
      timeoutMs: deps.timeoutMs ?? 15000,
      fetchFn: deps.fetchFn,
      identity: deps.identity,
    });

    return (response.body?.data as Record<string, any>) ?? null;
  } catch (error) {
    if (error instanceof ServerRefusal && error.status === 404) return null;
    throw error;
  }
}

/**
 * The last price this store paid for a product, and the bill it paid it on. A product the store has
 * never bought in is `null` — not a hint invented from the item master.
 */
export async function readLastInward(
  key: { productId: string | number; supplierId?: string | number },
  deps: PurchaseReadDeps = {}
): Promise<Record<string, any> | null> {
  const response = await apiRequest<Record<string, unknown>>({
    method: "GET",
    path: "/api/till/purchases/last-inward",
    query: {
      product_id: String(key.productId),
      supplier_id:
        key.supplierId === undefined || key.supplierId === "" ? undefined : String(key.supplierId),
    },
    timeoutMs: deps.timeoutMs ?? 10000,
    fetchFn: deps.fetchFn,
    identity: deps.identity,
  });

  const last = response.body?.last;

  return last && typeof last === "object" ? (last as Record<string, any>) : null;
}
