import { describe, it, expect, beforeEach, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { SyncRuntime } from "./syncRuntime";
import { companySettingsService } from "../settings/companySettingsService";
import { offlineCapabilityGuard } from "../auth/offlineCapabilityGuard";
import { onlineTransactionService } from "./onlineTransactionService";
import type { PullClient, PullResponse } from "./deltaPullService";

const pull: PullClient = {
  pull: async (_storeId, _cursors, types) => {
    const changes: PullResponse["changes"] = {};
    for (const type of types ?? []) {
      changes[type] = { rows: [], next_cursor: 0, has_more: false };
    }
    return { epoch: 1, changes };
  },
};

const drainer = () => ({
  drain: async () => ({
    accepted: 0,
    duplicate: 0,
    rejected: 0,
    conflict: 0,
    mergeOffer: 0,
    sent: 0,
    waiting: 0,
    paused: false,
  }),
});

/**
 * SYNC-111 / T6.5: an owner's settings save used to wait for the next launch.
 * The runtime now reads the settings document on boot and on every manual run,
 * and on ordinary runs once per window, so the guard sees the policy that pull.
 */
describe("Feature config freshness (SYNC-111 / T6.5)", () => {
  let clock: number;

  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    clock = 1_000_000;
    (onlineTransactionService as unknown as { connectionState: string }).connectionState = "online";
  });

  it("reads settings on boot, and not again inside the freshness window", async () => {
    const refresh = vi.fn(async () => {});
    const runtime = new SyncRuntime({
      storeId: "1",
      pullClient: pull,
      drainer: drainer(),
      refreshSettings: refresh,
      now: () => clock,
    });

    await runtime.orchestrator.run("boot");
    expect(refresh).toHaveBeenCalledTimes(1);

    clock += 5_000;
    await runtime.orchestrator.run("interval");
    expect(refresh).toHaveBeenCalledTimes(1);

    clock += 60_000;
    await runtime.orchestrator.run("interval");
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("a manual Sync now always re-reads settings", async () => {
    const refresh = vi.fn(async () => {});
    const runtime = new SyncRuntime({
      storeId: "1",
      pullClient: pull,
      drainer: drainer(),
      refreshSettings: refresh,
      now: () => clock,
    });

    await runtime.orchestrator.run("boot");
    await runtime.orchestrator.run("manual");

    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("a failed settings read keeps the cached document and fails no phase", async () => {
    const runtime = new SyncRuntime({
      storeId: "1",
      pullClient: pull,
      drainer: drainer(),
      refreshSettings: async () => {
        throw new Error("settings endpoint down");
      },
      now: () => clock,
    });

    const result = await runtime.orchestrator.run("boot");

    expect(result.failures).toEqual([]);
    // Cached settings still answer the guard.
    (onlineTransactionService as unknown as { connectionState: string }).connectionState = "offline";
    expect(offlineCapabilityGuard.isOperationAllowed("create_sale", "cashier").allowed).toBe(true);
  });

  it("a policy saved between runs reaches the guard on the next pull", async () => {
    // The till's cached document starts permissive.
    await companySettingsService.updateLocalFromRemote({
      feature_flags: { allow_offline_billing: true },
      offline_permissions: {},
    });

    const runtime = new SyncRuntime({
      storeId: "1",
      pullClient: pull,
      drainer: drainer(),
      refreshSettings: async () => {
        await companySettingsService.updateLocalFromRemote({
          feature_flags: { allow_offline_billing: false },
        });
      },
      now: () => clock,
    });

    await runtime.orchestrator.run("boot");

    (onlineTransactionService as unknown as { connectionState: string }).connectionState = "offline";
    const refused = offlineCapabilityGuard.isOperationAllowed("create_sale", "cashier");
    expect(refused.allowed).toBe(false);
    expect(refused.reason).toContain("offline billing off");
  });
});