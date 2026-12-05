import { apiRequest, recordLatency, type ApiRequestOptions } from "./transport";
import type { MasterKind } from "./types";

/**
 * ONL-006 — the server is the search authority (ADR 0004: no cache in phase
 * 1). Prefix queries against indexed columns; the server reports its own
 * duration in `took_ms` and on `X-Search-Time-Ms`.
 *
 * Latency is measured here on every answer; ADR 0004 reads these numbers if
 * the cache decision is ever revisited.
 */

export interface SearchHit {
  type: MasterKind;
  id: string | number;
  label: string;
  subtitle?: string | null;
  raw: Record<string, unknown>;
}

export interface SearchDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
  limit?: number;
}

function rowsFrom(body: Record<string, unknown> | null, ...keys: string[]): Record<string, unknown>[] {
  if (!body) return [];
  for (const key of keys) {
    const value = body[key];
    if (Array.isArray(value)) return value as Record<string, unknown>[];
  }
  const data = body.data;
  if (Array.isArray(data)) return data as Record<string, unknown>[];
  if (data && typeof data === "object" && Array.isArray((data as Record<string, unknown>).data)) {
    return (data as Record<string, unknown>).data as Record<string, unknown>[];
  }
  return [];
}

async function timed<T>(
  run: () => Promise<{ body: T; latencyMs: number }>,
): Promise<{ body: T; latencyMs: number }> {
  const result = await run();
  recordLatency(result.latencyMs);
  return result;
}

export async function searchProducts(query: string, deps: SearchDeps = {}): Promise<SearchHit[]> {
  const { body } = await timed(() =>
    apiRequest<Record<string, unknown>>({
      method: "GET",
      path: "/api/search/products",
      query: { query, limit: deps.limit ?? 25 },
      fetchFn: deps.fetchFn,
      identity: deps.identity,
      timeoutMs: deps.timeoutMs,
    }),
  );

  return rowsFrom(body, "products").map((row) => ({
    type: "product" as const,
    id: row.id as string | number,
    label: String(row.name ?? row.barcode ?? row.id),
    subtitle: (row.barcode as string | undefined) ?? null,
    raw: row,
  }));
}

export async function searchParties(query: string, deps: SearchDeps = {}): Promise<SearchHit[]> {
  const { body } = await timed(() =>
    apiRequest<Record<string, unknown>>({
      method: "GET",
      path: "/api/search/parties",
      query: { query, limit: deps.limit ?? 25 },
      fetchFn: deps.fetchFn,
      identity: deps.identity,
      timeoutMs: deps.timeoutMs,
    }),
  );

  return rowsFrom(body, "parties", "customers").map((row) => ({
    type: "party" as const,
    id: row.id as string | number,
    label: String(row.name ?? row.id),
    subtitle: (row.phone as string | undefined) ?? (row.gstin as string | undefined) ?? null,
    raw: row,
  }));
}

export async function searchSalespeople(query: string, deps: SearchDeps = {}): Promise<SearchHit[]> {
  const { body } = await timed(() =>
    apiRequest<Record<string, unknown>>({
      method: "GET",
      path: "/api/search/salespeople",
      query: { query, limit: deps.limit ?? 25 },
      fetchFn: deps.fetchFn,
      identity: deps.identity,
      timeoutMs: deps.timeoutMs,
    }),
  );

  return rowsFrom(body, "salespeople", "people")
    .slice(0, deps.limit ?? 25)
    .map((row) => ({
      type: "salesperson" as const,
      id: row.id as string | number,
      label: String(row.name ?? row.id),
      subtitle: (row.code as string | undefined) ?? null,
      raw: row,
    }));
}

export const searchByKind: Record<
  MasterKind,
  (query: string, deps?: SearchDeps) => Promise<SearchHit[]>
> = {
  product: searchProducts,
  party: searchParties,
  salesperson: searchSalespeople,
};
