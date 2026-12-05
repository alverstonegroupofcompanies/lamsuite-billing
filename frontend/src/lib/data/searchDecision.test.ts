import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { describe, it, expect, vi, afterEach } from "vitest";
import { searchByKind, searchProducts } from "./serverSearch";
import { getLastLatency, TransportError } from "./transport";
import { sqliteStorage } from "../db/sqliteStorage";

/**
 * T5.4 / ONL-006 — the search decision, kept as a contract.
 *
 * ADR 0004 decided phase 1 has no read cache: the server answers every
 * type-ahead from indexed prefix columns, and the till keeps no second copy of
 * the store's search data to answer from. That decision is only real while three
 * things hold — the seam has no local fallback, no cache table exists for one to
 * read, and the measurement behind the decision is recorded where a reader can
 * argue with it. This test checks all three; the numbers themselves live in the
 * ADR, which is also where a re-run has to be written down.
 */

const identity = { headers: { "X-Device-Token": "device-search-token" } };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const ADR = new URL("../../../../specs/adr/0004-search-and-read-cache.md", import.meta.url).pathname;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("search answers from the server, or not at all (ADR 0004)", () => {
  it("asks its own door for each kind and maps the server's rows", async () => {
    const calls: string[] = [];
    const fetchFn = vi.fn(async (input: any) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/api/till/masters/products")) return jsonResponse({ products: [{ id: 5, name: "Dolo 650", barcode: "890" }] });
      if (url.includes("/api/till/masters/parties")) return jsonResponse({ parties: [{ id: 6, name: "Anand", phone: "9847" }] });
      return jsonResponse({ salespeople: [{ id: 7, name: "Sree", code: "SK1" }] });
    }) as unknown as typeof fetch;

    const products = await searchProducts("dol", { fetchFn, identity });
    const parties = await searchByKind.party("ana", { fetchFn, identity });
    const people = await searchByKind.salesperson("sre", { fetchFn, identity });

    expect(calls.map((u) => new URL(u).pathname)).toEqual([
      "/api/till/masters/products",
      "/api/till/masters/parties",
      "/api/till/masters/salespeople",
    ]);
    expect(new URL(calls[0]).searchParams.get("limit")).toBe("25");
    expect(products[0]).toMatchObject({ type: "product", label: "Dolo 650", subtitle: "890" });
    expect(parties[0]).toMatchObject({ type: "party", label: "Anand", subtitle: "9847" });
    expect(people[0]).toMatchObject({ type: "salesperson", label: "Sree", subtitle: "SK1" });
  });

  it("has no local fallback: an unreachable server yields the error, never the till's own tables", async () => {
    const mirrorReads = vi.spyOn(sqliteStorage, "findAll");
    const fetchFn = vi.fn(async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;

    await expect(searchProducts("dolo", { fetchFn, identity })).rejects.toBeInstanceOf(TransportError);
    expect(mirrorReads).not.toHaveBeenCalled();
  });

  it("times every answer so the decision can be re-measured from the till", async () => {
    const before = getLastLatency().checkedAt;
    const started = Date.now();

    await searchProducts("dolo", {
      fetchFn: (async () => jsonResponse({ products: [], took_ms: 12 })) as unknown as typeof fetch,
      identity,
    });

    const after = getLastLatency();
    expect(after.checkedAt).not.toBeNull();
    expect(after.checkedAt).toBeGreaterThanOrEqual(before ?? started - 1);
    expect(after.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("keeps no search cache in the till's schema or source", () => {
    const schema = readFileSync(new URL("../db/sqliteStorage.ts", import.meta.url).pathname, "utf8");
    const tables = [...schema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]);

    expect(tables.filter((t) => /(^|_)(search|cache|fts)(_|$)/i.test(t))).toEqual([]);

    const sources = readdirSources(new URL("../", import.meta.url).pathname);
    expect(
      sources.filter((rel) => /search_cache|product_search_cache|fts_|MATCH\s*\(/.test(readFileSync(rel, "utf8")))
        .map((rel) => rel.replace(new URL("../", import.meta.url).pathname, ""))
    ).toEqual([]);
  });

  it("ADR 0004 records the decision, the numbers and the re-run still owed", () => {
    expect(existsSync(ADR)).toBe(true);
    const adr = readFileSync(ADR, "utf8");

    expect(adr).toMatch(/No read cache in phase 1/i);
    expect(adr).toContain("PERF=1");
    expect(adr).toMatch(/p95/);
    expect(adr).toMatch(/GET \/api\/search\/products/);
    // The measurement is SQLite; the staging MySQL run is the open half of T5.4.
    expect(adr).toMatch(/staging/i);
  });
});

function readdirSources(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = `${dir}/${entry}`;
    if (statSync(full).isDirectory()) {
      if (entry !== "node_modules") readdirSources(full, files);
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}
