import { describe, it, expect, beforeEach } from "vitest";
import { getMockDatabase } from "../db/sqliteStorage";
import { syncCursorStore } from "./syncCursorStore";

/**
 * SYNC-103 / T3.2: a cursor belongs to one store and one type. Another store's
 * cursor is never read, and a store switch clears its own cursors only.
 */
describe("syncCursorStore", () => {
  beforeEach(() => {
    getMockDatabase().reset();
  });

  it("stores and reads a cursor per store and type", async () => {
    await syncCursorStore.set("store-a", "product", 42, 1);
    await syncCursorStore.set("store-a", "party", 7, 1);

    expect(await syncCursorStore.get("store-a", "product")).toMatchObject({
      store_id: "store-a", entity_type: "product", seq: 42, epoch: 1,
    });
    expect((await syncCursorStore.get("store-a", "party"))?.seq).toBe(7);
    expect(await syncCursorStore.get("store-a", "batch")).toBeNull();
  });

  it("never serves store A's cursor to store B", async () => {
    await syncCursorStore.set("store-a", "product", 42, 1);
    await syncCursorStore.set("store-b", "product", 3, 1);

    expect((await syncCursorStore.get("store-a", "product"))?.seq).toBe(42);
    expect((await syncCursorStore.get("store-b", "product"))?.seq).toBe(3);

    const map = await syncCursorStore.all("store-b");
    expect(Object.keys(map)).toEqual(["product"]);
    expect(map.product.seq).toBe(3);
  });

  it("clears one store's cursors without touching the other's", async () => {
    await syncCursorStore.set("store-a", "product", 42, 1);
    await syncCursorStore.set("store-a", "party", 9, 1);
    await syncCursorStore.set("store-b", "product", 3, 1);

    await syncCursorStore.clear("store-a");

    expect(await syncCursorStore.all("store-a")).toEqual({});
    expect((await syncCursorStore.get("store-b", "product"))?.seq).toBe(3);
  });
});