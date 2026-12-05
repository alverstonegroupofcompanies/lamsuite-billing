import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LookupInUse,
  MASTER_CACHE_KEYS,
  clearMastersScope,
  createLookup,
  deleteLookup,
  invalidateMasters,
  listBatches,
  listLookups,
  listParties,
  listProducts,
  lookupReferences,
  mirrorHeldBatch,
  mirrorHeldProduct,
  removeHeldProduct,
} from "./serverMasters";
import { searchProducts } from "./serverSearch";
import { TTL_CAPS, memoryCache } from "./memoryCache";
import { TransportError } from "./transport";

/**
 * T3.1 — the till's masters are read from the store server and held in memory.
 *
 * Before this, every master screen answered out of `lib/db`: the list was the
 * device's copy of whatever the last pull left, so a price edited in the panel
 * was invisible until a restart. ONL-013 replaces that with an answer from the
 * server plus a courtesy cache — and a cache that cannot outlive its TTL, cannot
 * survive the write that made it wrong, and cannot be read when the server said
 * nothing.
 */

const identity = { headers: { "X-Device-Token": "device-test-token" } };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** A Response body is a stream that reads once, so every call gets its own. */
function responder(body: unknown, status = 200) {
  return vi.fn(async () => jsonResponse(body, status));
}

const UNIT_ROWS = [
  { id: 11, type: "unit", name: "Strip", code: "STP", config: { precision: 0 }, is_active: true, store_id: 3 },
  { id: 12, type: "unit", name: "Kilogram", code: "KGS", config: { precision: 3 }, is_active: true, store_id: 3 },
];

describe("the master read model", () => {
  beforeEach(() => {
    memoryCache.clear();
  });

  it("asks the server for the store's units and returns its rows", async () => {
    const fetchMock = responder({ success: true, lookups: UNIT_ROWS });

    const units = await listLookups("unit", { fetchFn: fetchMock, identity });

    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/till/masters/lookups?type=unit");
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");
    expect(units.map((u) => u.name)).toEqual(["Strip", "Kilogram"]);
    expect(units[1].config).toEqual({ precision: 3 });
  });

  it("holds a master list so typing does not re-fetch it, and refetches on demand", async () => {
    const fetchMock = responder({ success: true, lookups: UNIT_ROWS });

    await listLookups("unit", { fetchFn: fetchMock, identity });
    await listLookups("unit", { fetchFn: fetchMock, identity });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await listLookups("unit", { fetchFn: fetchMock, identity, force: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("expires a master list on the cache's own clock, never a screen's", async () => {
    const fetchMock = responder({ success: true, lookups: UNIT_ROWS });

    await listLookups("unit", { fetchFn: fetchMock, identity, ttlMs: 600_000 });

    const expires = memoryCache.expiresAt("masters:lookup:unit");
    expect(expires).not.toBeNull();
    expect(expires! - Date.now()).toBeLessThanOrEqual(TTL_CAPS.masters + 50);
  });

  it("reads batches on the stock clock because a batch row is stock", async () => {
    const fetchMock = responder({ success: true, batches: [{ id: 5, batch_no: "B1" }] });

    await listBatches({ fetchFn: fetchMock, identity, productId: 7 });

    expect(String(fetchMock.mock.calls[0][0])).toContain("product_id=7");
    const expires = memoryCache.expiresAt("stock:batch:7");
    expect(expires! - Date.now()).toBeLessThanOrEqual(TTL_CAPS.stock + 50);
  });

  it("invalidates only what a write touched", async () => {
    const lookups = responder({ success: true, lookups: UNIT_ROWS });
    const products = responder({ success: true, products: [{ id: 1, name: "Paracetamol" }] });

    await listLookups("unit", { fetchFn: lookups, identity });
    await listProducts({ fetchFn: products, identity });
    expect(lookups).toHaveBeenCalledTimes(1);
    expect(products).toHaveBeenCalledTimes(1);

    invalidateMasters("lookup");

    await listLookups("unit", { fetchFn: lookups, identity });
    await listProducts({ fetchFn: products, identity });
    expect(lookups).toHaveBeenCalledTimes(2);
    expect(products).toHaveBeenCalledTimes(1);
  });

  it("splits parties by type so a supplier list is not a customer list", async () => {
    const fetchMock = responder({ success: true, parties: [{ id: 2, name: "Ravi Medical", type: "supplier" }] });

    await listParties({ fetchFn: fetchMock, identity, type: "supplier" });
    await listParties({ fetchFn: fetchMock, identity, type: "customer" });

    expect(String(fetchMock.mock.calls[0][0])).toContain("type=supplier");
    expect(String(fetchMock.mock.calls[1][0])).toContain("type=customer");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("says nothing when the server says nothing, rather than answering from the device", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));

    await expect(listLookups("unit", { fetchFn: fetchMock, identity })).rejects.toBeInstanceOf(TransportError);
    expect(memoryCache.peek("masters:lookup:unit")).toBeUndefined();
  });

  it("keys a master write so a dropped answer can be retried without duplicating the row", async () => {
    const fetchMock = responder({ success: true, lookup: { id: 21, name: "Vial" } }, 201);

    const saved = await createLookup({ type: "unit", name: "Vial", code: "VIL" }, { fetchFn: fetchMock, identity, key: "unit_key_1" });

    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/till/masters/lookups");
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
    expect(fetchMock.mock.calls[0][1].headers["X-Idempotency-Key"]).toBe("unit_key_1");
    expect(saved.id).toBe(21);
  });

  it("reports a unit in use as the products that hold it and the units that can take them", async () => {
    const fetchMock = responder(
      {
        success: false,
        code: "LOOKUP_IN_USE",
        message: 'Unit "Vial" is assigned to 2 product(s).',
        referencing_products: ["Inj Alpha", "Inj Beta"],
        candidate_units: [{ id: 9, name: "Box" }],
      },
      409,
    );

    const attempt = deleteLookup(12, { fetchFn: fetchMock, identity, key: "del_1" });

    await expect(attempt).rejects.toBeInstanceOf(LookupInUse);
    await expect(attempt).rejects.toMatchObject({
      message: 'Unit "Vial" is assigned to 2 product(s).',
      references: ["Inj Alpha", "Inj Beta"],
      candidates: [{ id: 9, name: "Box" }],
    });
  });

  it("narrows a list read on the server, and holds the narrowed answer apart", async () => {
    const fetchMock = responder({ success: true, products: [{ id: 1, name: "Paracetamol 500" }] });

    await listProducts({ fetchFn: fetchMock, identity, q: "para" });
    await listProducts({ fetchFn: fetchMock, identity });

    expect(String(fetchMock.mock.calls[0][0])).toContain("q=para");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(memoryCache.peek(MASTER_CACHE_KEYS.products(undefined, "para"))).toHaveLength(1);
  });

  it("asks the server for a scanned barcode rather than filtering its own copy", async () => {
    const fetchMock = responder({ success: true, products: [{ id: 4, name: "Crocin Tablet" }] });

    const hits = await listProducts({ fetchFn: fetchMock, identity, barcode: "8905550001112" });

    expect(String(fetchMock.mock.calls[0][0])).toContain("barcode=8905550001112");
    expect(hits).toHaveLength(1);

    await listProducts({ fetchFn: fetchMock, identity });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("folds a product the till saved into the list it holds, in its old place", async () => {
    const fetchMock = responder({
      success: true,
      products: [
        { id: 1, name: "Dolo 650", mrp: 50 },
        { id: 2, name: "Panadol", mrp: 90 },
      ],
    });

    await listProducts({ fetchFn: fetchMock, identity });
    mirrorHeldProduct({ id: 1, name: "Dolo 650", mrp: 55 });

    expect(memoryCache.peek(MASTER_CACHE_KEYS.products())?.map((p) => [p.id, p.mrp])).toEqual([
      [1, 55],
      [2, 90],
    ]);
    // Folding a row in is not a reason to keep the list alive longer.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // A product that was not in the list belongs at the end of it.
    mirrorHeldProduct({ id: 3, name: "Arphacold", mrp: 20 });
    expect(memoryCache.peek(MASTER_CACHE_KEYS.products())?.map((p) => p.id)).toEqual([1, 2, 3]);

    // A product the server archived leaves the list the screen is showing.
    removeHeldProduct(2);
    expect(memoryCache.peek(MASTER_CACHE_KEYS.products())?.map((p) => p.id)).toEqual([1, 3]);
  });

  it("leaves a list the till never read unheld, and mirrors a batch onto its product", async () => {
    removeHeldProduct(7);
    expect(memoryCache.size()).toBe(0);

    const fetchMock = responder({
      success: true,
      batches: [
        { id: 8, product_id: 3, batch_no: "B1", stock_qty: 4 },
        { id: 9, product_id: 3, batch_no: "B2", stock_qty: 1 },
      ],
    });

    await listBatches({ fetchFn: fetchMock, identity, productId: 3 });
    mirrorHeldBatch({ id: 8, product_id: 3, batch_no: "B1", stock_qty: 0 });

    expect(memoryCache.peek(MASTER_CACHE_KEYS.batches(3))?.map((b) => b.stock_qty)).toEqual([0, 1]);
  });

  it("asks who still uses a master before it offers a delete", async () => {
    const fetchMock = responder({
      success: true,
      type: "unit",
      references: ["Inj Alpha"],
      candidates: [{ id: 9, name: "Box" }],
    });

    const guard = await lookupReferences(12, { fetchFn: fetchMock, identity });

    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/till/masters/lookups/12/references");
    expect(guard).toEqual({ references: ["Inj Alpha"], candidates: [{ id: 9, name: "Box" }] });
  });

  it("carries the chosen replacement on the delete the operator agreed to", async () => {
    const fetchMock = responder({ success: true, reassigned_count: 2 });

    const moved = await deleteLookup(12, { fetchFn: fetchMock, identity, key: "del_2", reassignTo: 9 });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/api/till/masters/lookups/12");
    expect(init.method).toBe("DELETE");
    expect(JSON.parse(init.body)).toEqual({ reassign_to: 9 });
    expect(moved).toBe(2);
  });

  it("throws away another store's answers when the till moves on", async () => {
    const lookups = responder({ success: true, lookups: UNIT_ROWS });
    const parties = responder({ success: true, parties: [{ id: 2, name: "Ravi Medical" }] });

    await listLookups("unit", { fetchFn: lookups, identity });
    await listParties({ fetchFn: parties, identity, type: "customer" });
    // A document list the till cached on its way out of the store goes too: a
    // held answer from store A on store B's counter is the wrong store's bill.
    memoryCache.prime("lists:invoice", [{ id: 90 }]);

    clearMastersScope();

    expect(memoryCache.peek("masters:lookup:unit")).toBeUndefined();
    expect(memoryCache.peek("lists:invoice")).toBeUndefined();

    await listLookups("unit", { fetchFn: lookups, identity });
    await listParties({ fetchFn: parties, identity, type: "customer" });
    expect(lookups).toHaveBeenCalledTimes(2);
    expect(parties).toHaveBeenCalledTimes(2);
  });

  it("searches the rows a list would show, through the same door", async () => {
    const fetchMock = responder({ success: true, products: [{ id: 1, name: "Paracetamol" }], took_ms: 3 });

    const hits = await searchProducts("para", { fetchFn: fetchMock, identity });

    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("/api/till/masters/products");
    expect(url).toContain("q=para");
    expect(hits[0]).toMatchObject({ type: "product", id: 1, label: "Paracetamol" });
  });

  it("reads a page of a long list without losing the page it asked for", async () => {
    const fetchMock = responder({ success: true, products: [{ id: 1, name: "Paracetamol" }] });

    await listProducts({ fetchFn: fetchMock, identity, page: 2, page_size: 500 });

    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("page=2");
    expect(url).toContain("page_size=500");
    expect(memoryCache.peek(MASTER_CACHE_KEYS.products(2))).toHaveLength(1);
  });
});
