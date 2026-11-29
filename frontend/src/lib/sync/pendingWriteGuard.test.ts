import { describe, it, expect, beforeEach } from "vitest";
import { sqliteStorage, getMockDatabase } from "../db/sqliteStorage";
import { applyDelta } from "./deltaApply";

/**
 * SYNC-109 / T3.8: a server delta must not clobber an edit that is still waiting
 * in the queue. The cursor still advances; the row is left for the push verdict.
 */
describe("pending write guard", () => {
  beforeEach(() => {
    getMockDatabase().reset();
  });

  const page = (rows: any[], cursor = 10) => ({
    product: { rows, next_cursor: cursor, has_more: false },
  });

  const changing = (id: string) => ({
    id, op: "updated", version: 4, changed_fields: ["mrp"], payload: { id, name: "P" + id, mrp: 99 },
  });

  it("skips a row the queue still holds and applies the rest of the page", async () => {
    await sqliteStorage.insertRecord("sync_queue", "q1", {
      id: "q1", entity_type: "product", entity_id: "11", action: "update",
      payload_json: "{}", status: "pending", retry_count: 0, created_at: Date.now(),
    });

    const result = await applyDelta("store-a", page([changing("11"), changing("12")]), 1);

    expect(result.written).toBe(1);
    expect(await sqliteStorage.findById("products", "11")).toBeNull();
    expect(await sqliteStorage.findById("products", "12")).not.toBeNull();
  });

  it("applies the same row once the queue no longer holds it", async () => {
    await sqliteStorage.insertRecord("sync_queue", "q1", {
      id: "q1", entity_type: "product", entity_id: "11", action: "update",
      payload_json: "{}", status: "synced", retry_count: 0, created_at: Date.now(),
    });

    const result = await applyDelta("store-a", page([changing("11")]), 1);

    expect(result.written).toBe(1);
    expect((await sqliteStorage.findById<any>("products", "11"))?.mrp).toBe(99);
  });

  it("still moves the cursor when the only row on the page was skipped", async () => {
    await sqliteStorage.insertRecord("sync_queue", "q1", {
      id: "q1", entity_type: "product", entity_id: "11", action: "update",
      payload_json: "{}", status: "pending", retry_count: 0, created_at: Date.now(),
    });

    await applyDelta("store-a", page([changing("11")], 77), 1);

    const cursor = await sqliteStorage.findById<any>("sync_cursors", "store-a:product");
    expect(cursor?.seq).toBe(77);
  });
});