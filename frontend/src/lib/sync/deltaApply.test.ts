import { describe, it, expect, beforeEach } from "vitest";
import { registerMockHandler } from "../ipc/ipcBridge";
import { applyDelta, type PullChanges } from "./deltaApply";

/**
 * SYNC-102/104 / T3.3: a pull response becomes exactly one db_apply call —
 * writes, tombstones and cursors together — so a half-applied page is impossible.
 */
describe("deltaApply", () => {
  let captured: any;
  let failure: Error | null;

  beforeEach(() => {
    captured = null;
    failure = null;
    registerMockHandler("db:apply", async (args: any) => {
      if (failure) throw failure;
      captured = args;
      return {
        success: true,
        written: args.writes.length,
        deleted: args.deletes.length,
        cursors: args.cursors.length,
      };
    });
  });

  const changes = (overrides: Partial<PullChanges> = {}): PullChanges => ({
    product: {
      rows: [
        { id: "11", op: "created", version: 1, changed_fields: null, payload: { id: "11", name: "Dolo 650", version: 1 } },
        { id: "12", op: "updated", version: 3, changed_fields: ["mrp"], payload: { id: "12", name: "Crocin", mrp: 30, version: 3 } },
        { id: "13", op: "deleted", version: 4, changed_fields: null, payload: null },
      ],
      next_cursor: 42,
      has_more: false,
    },
    ...overrides,
  });

  it("maps rows to writes, tombstones to deletes and cursors to their type", async () => {
    const result = await applyDelta("store-a", changes(), 7);

    expect(result).toMatchObject({ written: 2, deleted: 1, cursors: 1, has_more: false });
    expect(captured.store_id).toBe("store-a");
    expect(captured.writes).toEqual([
      { table: "products", id: "11", record: { id: "11", name: "Dolo 650", version: 1 }, version: 1 },
      { table: "products", id: "12", record: { id: "12", name: "Crocin", mrp: 30, version: 3 }, version: 3 },
    ]);
    expect(captured.deletes).toEqual([{ table: "products", id: "13" }]);
    expect(captured.cursors).toEqual([{ entity_type: "product", seq: 42, epoch: 7 }]);
  });

  it("puts a party in the table its type names and deletes it from all of them", async () => {
    await applyDelta("store-a", {
      party: {
        rows: [
          { id: "p1", op: "updated", version: 2, changed_fields: ["phone"], payload: { id: "p1", type: "supplier", name: "Sun Pharma" } },
          { id: "p2", op: "deleted", version: 5, changed_fields: null, payload: null },
        ],
        next_cursor: 9,
        has_more: false,
      },
    }, 1);

    expect(captured.writes).toEqual([
      { table: "suppliers", id: "p1", record: { id: "p1", type: "supplier", name: "Sun Pharma", version: 2 }, version: 2 },
    ]);
    expect(captured.deletes.map((d: any) => d.table).sort()).toEqual(
      ["customers", "doctors", "patients", "suppliers"],
    );
    expect(new Set(captured.deletes.map((d: any) => d.id))).toEqual(new Set(["p2"]));
  });

  it("saves the last delivered cursor even when more pages remain", async () => {
    const result = await applyDelta("store-a", {
      product: { rows: [], next_cursor: 42, has_more: true },
    }, 1);

    expect(captured.cursors).toEqual([{ entity_type: "product", seq: 42, epoch: 1 }]);
    expect(captured.writes).toEqual([]);
    expect(result.has_more).toBe(true);
  });

  it("propagates a failed apply instead of pretending the page landed", async () => {
    failure = new Error("disk full");

    await expect(applyDelta("store-a", changes(), 7)).rejects.toThrow("disk full");
  });
});