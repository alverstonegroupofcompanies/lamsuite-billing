import { describe, it, expect, beforeEach } from "vitest";
import { getMockDatabase } from "../db/sqliteStorage";
import { pullAndApply, type PullClient, type PullResponse } from "./deltaPullService";
import { syncCursorStore } from "./syncCursorStore";

/**
 * SYNC-105 / T3.4: a pull that dies between pages resumes from the last
 * committed cursor — no page is downloaded or applied twice.
 */
describe("pullAndApply", () => {
  beforeEach(() => {
    getMockDatabase().reset();
  });

  const page = (cursor: number, hasMore: boolean, ids: string[] = []): PullResponse => ({
    epoch: 1,
    changes: {
      product: {
        rows: ids.map((id) => ({ id, op: "created", version: 1, changed_fields: null, payload: { id, name: "P" + id } })),
        next_cursor: cursor,
        has_more: hasMore,
      },
    },
    resync_required: [],
  });

  it("walks every page and leaves the last cursor saved", async () => {
    const asked: Array<Record<string, number>> = [];
    const responses = [page(10, true, ["1"]), page(20, false, ["2"])];
    const client: PullClient = {
      pull: async (_store, cursors) => {
        asked.push(cursors);
        return responses.shift()!;
      },
    };

    const result = await pullAndApply("store-a", client);

    expect(result.pages).toBe(2);
    expect(result.applied).toBe(2);
    expect(asked).toEqual([{}, { product: 10 }]);
    expect((await syncCursorStore.get("store-a", "product"))?.seq).toBe(20);
  });

  it("resumes from the committed page after a crash, not from zero", async () => {
    const calls: Array<Record<string, number>> = [];
    let failSecond = true;
    const client: PullClient = {
      pull: async (_store, cursors) => {
        calls.push(cursors);
        if (failSecond && calls.length === 2) throw new Error("network died");
        return failSecond ? page(10, true, ["1"]) : page(20, false, ["2"]);
      },
    };

    await expect(pullAndApply("store-a", client)).rejects.toThrow("network died");
    expect((await syncCursorStore.get("store-a", "product"))?.seq).toBe(10);

    failSecond = false;
    const resumed = await pullAndApply("store-a", client);

    expect(calls[2]).toEqual({ product: 10 });
    expect(resumed.applied).toBe(1);
    expect((await syncCursorStore.get("store-a", "product"))?.seq).toBe(20);
  });

  it("returns only counts — never rows the POS could read from the wire", async () => {
    const client: PullClient = {
      pull: async () => page(10, false, ["1"]),
    };

    const result = await pullAndApply("store-a", client);

    expect(Object.keys(result).sort()).toEqual(["applied", "pages", "resync"]);
    const local = await (await import("../db/sqliteStorage")).sqliteStorage.findAll<any>("products");
    expect(local.map((r) => r.id)).toEqual(["1"]);
  });

  it("clears the cursor of a type the server says must resync, and reports it", async () => {
    await syncCursorStore.set("store-a", "product", 5, 1);

    const client: PullClient = {
      pull: async () => ({
        epoch: 2,
        changes: {},
        resync_required: [{ type: "product", reason: "epoch_mismatch" }],
      }),
    };

    const result = await pullAndApply("store-a", client);

    expect(result.resync).toEqual([{ type: "product", reason: "epoch_mismatch" }]);
    expect(await syncCursorStore.get("store-a", "product")).toBeNull();
  });

  it("sends the epoch its cursors were written under and recovers from a restore in one run", async () => {
    await syncCursorStore.set("store-a", "product", 5, 1);
    const seen: Array<number | undefined> = [];
    const client: PullClient = {
      pull: async (_store, _cursors, _types, epoch) => {
        seen.push(epoch);
        if (epoch === 1) {
          return { epoch: 2, changes: {}, resync_required: [{ type: "product", reason: "epoch_mismatch" }] };
        }
        return {
          epoch: 2,
          changes: {
            product: {
              rows: [{ id: "1", op: "created", version: 1, changed_fields: null, payload: { id: "1", name: "Restored" } }],
              next_cursor: 9,
              has_more: false,
            },
          },
          resync_required: [],
        };
      },
    };

    const result = await pullAndApply("store-a", client);

    expect(seen).toEqual([1, undefined]);
    expect(result.resync).toEqual([{ type: "product", reason: "epoch_mismatch" }]);
    expect(result.applied).toBe(1);
    expect(await syncCursorStore.get("store-a", "product")).toMatchObject({ seq: 9, epoch: 2 });
  });
});