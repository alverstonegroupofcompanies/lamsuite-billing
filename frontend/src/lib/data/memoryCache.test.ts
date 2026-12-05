import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryCache, TTL_CAPS, type NoticeShape } from "./memoryCache";

/**
 * T2.3 / ONL-013 — the till may hold a server answer in memory, and only there.
 *
 * The rules the cache exists to enforce: a master ages out in 60 s and anything
 * about stock or price in 10 s, a change the operator just made is visible
 * immediately (the screen refreshes rather than trusting what it holds), a live
 * notice drops what it names, and a store switch or a sign-out drops everything —
 * including an answer that was still in flight when the till changed hands, which
 * is the one way a memory cache can put another store's product on the counter.
 */

const clock = (() => {
  let now = 1_000_000;
  return { now: () => now, advance: (ms: number) => { now += ms; } };
})();

let cache: MemoryCache;

beforeEach(() => {
  clock.advance(0);
  cache = new MemoryCache({ now: clock.now });
});

describe("age (ONL-013)", () => {
  it("serves a second read from memory and asks the server again once it ages out", async () => {
    const loader = vi.fn(async () => [{ id: 1, name: "Paracetamol" }]);

    expect(await cache.load("masters:product", loader, { scope: "masters" })).toHaveLength(1);
    expect(await cache.load("masters:product", loader, { scope: "masters" })).toHaveLength(1);
    expect(loader).toHaveBeenCalledTimes(1);

    clock.advance(TTL_CAPS.masters + 1);
    await cache.load("masters:product", loader, { scope: "masters" });
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("refuses a life longer than the scope allows", async () => {
    const loader = vi.fn(async () => "batch");

    await cache.load("stock:batch:4", loader, { scope: "stock", ttlMs: 10 * 60_000 });
    clock.advance(TTL_CAPS.stock + 1);

    await cache.load("stock:batch:4", loader, { scope: "stock" });
    expect(loader).toHaveBeenCalledTimes(2);

    await cache.load("price:list", loader, { scope: "price", ttlMs: 90_000 });
    clock.advance(TTL_CAPS.price + 1);
    await cache.load("price:list", loader, { scope: "price" });
    // Two keys, each asked for a longer life than its scope allows, each aged out once.
    expect(loader).toHaveBeenCalledTimes(4);
  });

  it("never holds a value past its cap, however the caller asked", () => {
    cache.prime("masters:party", "p", { scope: "masters", ttlMs: 86_400_000 });
    expect(cache.expiresAt("masters:party")).toBe(clock.now() + TTL_CAPS.masters);

    cache.prime("stock:qty", "s", { scope: "stock" });
    expect(cache.expiresAt("stock:qty")).toBe(clock.now() + TTL_CAPS.stock);
  });
});

describe("a change the operator just made", () => {
  it("replaces a held answer without buying it a longer life", async () => {
    await cache.load("masters:product", async () => [{ id: 1, name: "Old" }], { scope: "masters" });
    const born = cache.expiresAt("masters:product");

    expect(cache.replace("masters:product", [{ id: 1, name: "New" }])).toBe(true);
    expect(cache.peek("masters:product")).toEqual([{ id: 1, name: "New" }]);
    expect(cache.expiresAt("masters:product")).toBe(born);

    clock.advance(TTL_CAPS.masters + 1);
    expect(cache.replace("masters:product", [{ id: 1, name: "Later" }])).toBe(false);
    expect(cache.peek("masters:product")).toBeUndefined();
  });

  it("invents nothing for a key the till is not holding", () => {
    expect(cache.replace("masters:party", [{ id: 9 }])).toBe(false);
    expect(cache.size()).toBe(0);
  });

  it("reads through on an explicit refresh, and stores the fresh answer", async () => {
    let stock = 9;
    const loader = vi.fn(async () => stock);

    expect(await cache.load("stock:qty:7", loader, { scope: "stock" })).toBe(9);

    stock = 8;
    expect(await cache.load("stock:qty:7", loader, { scope: "stock" })).toBe(9);
    expect(await cache.load("stock:qty:7", loader, { scope: "stock", force: true })).toBe(8);
    expect(loader).toHaveBeenCalledTimes(2);

    stock = 7;
    expect(await cache.load("stock:qty:7", loader, { scope: "stock" })).toBe(8);
  });

  it("does not fetch twice when two screens refresh the same thing at once", async () => {
    let release: ((value: string) => void) | null = null;
    const loader = vi.fn(() => new Promise<string>((resolve) => { release = resolve; }));

    const first = cache.load("masters:product", loader, { scope: "masters", force: true });
    const second = cache.load("masters:product", loader, { scope: "masters", force: true });
    release!("answered");

    expect(await first).toBe("answered");
    expect(await second).toBe("answered");
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("keeps a failed load out of the cache so the next reader tries again", async () => {
    const failing = vi.fn(async () => { throw new Error("the server did not answer"); });

    await expect(cache.load("masters:product", failing, { scope: "masters" })).rejects.toThrow("did not answer");
    expect(cache.size()).toBe(0);

    const working = vi.fn(async () => "product list");
    expect(await cache.load("masters:product", working, { scope: "masters" })).toBe("product list");
    expect(working).toHaveBeenCalledTimes(1);
  });

  it("shares a rejection with everyone waiting on the same answer", async () => {
    let reject: ((error: Error) => void) | null = null;
    const loader = vi.fn(() => new Promise<string>((_resolve, r) => { reject = r; }));

    const first = cache.load("lists:bills", loader);
    const second = cache.load("lists:bills", loader);
    reject!(new Error("dropped"));

    await expect(first).rejects.toThrow("dropped");
    await expect(second).rejects.toThrow("dropped");
    expect(loader).toHaveBeenCalledTimes(1);
    expect(cache.size()).toBe(0);
  });
});

describe("what a notice drops", () => {
  const notice = (over: Partial<NoticeShape>): NoticeShape => ({
    kind: "stock.changed",
    entity: "batch",
    id: 12,
    number: null,
    at: "2026-12-05T10:00:00+05:30",
    ...over,
  });

  it("drops what the notice names and leaves the rest", async () => {
    const batch12 = vi.fn(async () => "batch 12");
    const batch13 = vi.fn(async () => "batch 13");
    const products = vi.fn(async () => "products");

    await cache.load("stock:batch:12", batch12, { scope: "stock", tags: tagsOf("stock:batch:12") });
    await cache.load("stock:batch:13", batch13, { scope: "stock", tags: tagsOf("stock:batch:13") });
    await cache.load("masters:product", products, { scope: "masters", tags: tagsOf("masters:product") });
    expect(cache.size()).toBe(3);

    expect(cache.dropNotice(notice({ kind: "stock.changed", entity: "batch" }))).toBe(2);

    expect(cache.peek("stock:batch:12")).toBeUndefined();
    expect(cache.peek("stock:batch:13")).toBeUndefined();
    expect(cache.peek("masters:product")).toBe("products");

    await cache.load("stock:batch:12", batch12, { scope: "stock" });
    expect(batch12).toHaveBeenCalledTimes(2);
    expect(products).toHaveBeenCalledTimes(1);
  });

  it("drops a master by its entity, not the whole catalog", async () => {
    await cache.load("masters:product", async () => "products", { scope: "masters", tags: ["product", "masters"] });
    await cache.load("masters:party", async () => "parties", { scope: "masters", tags: ["party", "masters"] });

    cache.dropNotice(notice({ kind: "master.changed", entity: "product" }));

    expect(cache.peek("masters:product")).toBeUndefined();
    expect(cache.peek("masters:party")).toBe("parties");
  });

  it("drops nothing for a notice about a document nobody cached", () => {
    cache.prime("lists:bills", "today's bills", { tags: ["invoice", "lists"] });
    expect(cache.dropNotice(notice({ kind: "held_bill.changed", entity: "held_bill" }))).toBe(0);
    expect(cache.peek("lists:bills")).toBe("today's bills");
  });
});

describe("memory only (ONL-013)", () => {
  it("leaves nothing on the device", async () => {
    await cache.load("masters:product", async () => "products", { scope: "masters" });
    cache.prime("lists:bills", "this morning's bills");
    cache.dropNotice({ kind: "master.changed", entity: "product", id: 1, number: null, at: "x" });

    expect(localStorage.length).toBe(0);
  });
});

describe("the till changing hands", () => {
  it("keeps everything on sign-in and drops everything on a switch", async () => {
    await cache.load("masters:product", async () => "store 7 products", { scope: "masters" });
    expect(cache.size()).toBe(1);

    cache.clear("staff-sign-out");
    expect(cache.size()).toBe(0);
    expect(cache.peek("masters:product")).toBeUndefined();
  });

  it("refuses an answer that was still in flight when the store changed", async () => {
    let release: ((value: string) => void) | null = null;
    const stale = cache.load("masters:product", () => new Promise<string>((resolve) => { release = resolve; }), {
      scope: "masters",
    });

    cache.clear("store-switch");
    release!("store 7's products");

    expect(await stale).toBe("store 7's products");
    expect(cache.size()).toBe(0);
    expect(cache.peek("masters:product")).toBeUndefined();
  });

  it("counts what it served from memory, so a slow screen can be explained", async () => {
    const loader = vi.fn(async () => "x");
    await cache.load("lists:bills", loader);
    await cache.load("lists:bills", loader);
    cache.drop("lists:bills");

    expect(cache.stats()).toEqual({ hits: 1, misses: 1, drops: 1 });
  });
});

/** A key's own shape is its tags: `stock:batch:12` → stock, batch. */
function tagsOf(key: string): string[] {
  return key.split(":").slice(0, 2);
}
