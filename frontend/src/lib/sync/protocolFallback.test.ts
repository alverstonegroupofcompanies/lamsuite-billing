import { describe, it, expect, beforeEach, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { resolveSyncProtocol, setSyncProtocol, getSyncProtocol, __resetSyncProtocol } from "./syncProtocol";

/**
 * SYN-005 / T8.4 — the canary switch: only an explicit `false` moves a store to
 * the v1 master-delta pull, and a runtime on v1 must not touch the v2 feed.
 */

const pullMasterDelta = vi.fn(async () => ({
  success: true,
  appliedProducts: 1,
  appliedBatches: 0,
  appliedParties: 0,
  newWatermark: 5,
  lastResetAt: null,
  resetProducts: false,
  resetCustomers: false,
}));

vi.mock("./cloudDeltaSyncService", () => ({
  cloudDeltaSyncService: { pullMasterDelta },
}));

vi.mock("./masterDeltaFetch", () => ({
  masterDeltaClient: (storeId: string) => ({ storeId }),
}));

describe("sync protocol fallback (T8.4)", () => {
  beforeEach(async () => {
    __resetSyncProtocol();
    pullMasterDelta.mockClear();
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
  });

  it("only an explicit off moves the store to v1", () => {
    expect(resolveSyncProtocol(undefined)).toBe("v2");
    expect(resolveSyncProtocol({})).toBe("v2");
    expect(resolveSyncProtocol({ sync_protocol_v2: true })).toBe("v2");
    expect(resolveSyncProtocol({ sync_protocol_v2: false })).toBe("v1");
  });

  it("a runtime on v1 pulls masters through the kept v1 door, not the v2 feed", async () => {
    const { SyncRuntime } = await import("./syncRuntime");
    const v2Calls: string[][] = [];
    const runtime = new SyncRuntime({
      storeId: "store-a",
      pullClient: {
        pull: async (_store, _cursors, types) => {
          v2Calls.push([...(types ?? [])]);
          return { epoch: 1, changes: {} };
        },
      },
      drainer: { drain: async () => ({ accepted: 0, duplicate: 0, rejected: 0, conflict: 0, mergeOffer: 0, sent: 0, waiting: 0, paused: false }) },
    });

    setSyncProtocol("v1");
    await runtime.orchestrator.boot();

    expect(pullMasterDelta).toHaveBeenCalled();
    expect(v2Calls).toEqual([]);

    setSyncProtocol("v2");
    await runtime.orchestrator.run("manual");

    expect(v2Calls.length).toBeGreaterThan(0);
    expect(getSyncProtocol()).toBe("v2");
  });
});