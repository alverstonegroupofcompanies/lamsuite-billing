import { describe, it, expect, beforeEach, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { SyncRuntime } from "./syncRuntime";
import { companySettingsService } from "../settings/companySettingsService";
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

/**
 * SYNC-111 / T6.5: an owner's settings save used to wait for the next launch.
 * The runtime now reads the settings document on boot and on every manual run,
 * and on ordinary runs once per window, so the till sees the policy that pull.
 */
describe("Feature config freshness (SYNC-111 / T6.5)", () => {
  let clock: number;

  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    clock = 1_000_000;
  });

  it("reads settings on boot, and not again inside the freshness window", async () => {
    const refresh = vi.fn(async () => {});
    const runtime = new SyncRuntime({
      storeId: "1",
      pullClient: pull,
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
      refreshSettings: refresh,
      now: () => clock,
    });

    await runtime.orchestrator.run("boot");
    await runtime.orchestrator.run("manual");

    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("a failed settings read keeps the cached document and fails no phase", async () => {
    await companySettingsService.updateLocalFromRemote({
      feature_flags: { allow_pos_stock_edit: true },
    });

    const runtime = new SyncRuntime({
      storeId: "1",
      pullClient: pull,
      refreshSettings: async () => {
        throw new Error("settings endpoint down");
      },
      now: () => clock,
    });

    const result = await runtime.orchestrator.run("boot");

    expect(result.failures).toEqual([]);
    // The cached document still answers the till after a failed read.
    expect(companySettingsService.getSettings().allow_pos_stock_edit).toBe(true);
  });

  it("a policy saved between runs reaches the till on the next pull", async () => {
    // The till's cached document starts permissive.
    await companySettingsService.updateLocalFromRemote({
      feature_flags: { allow_pos_stock_edit: true },
    });
    expect(companySettingsService.getSettings().allow_pos_stock_edit).toBe(true);

    const runtime = new SyncRuntime({
      storeId: "1",
      pullClient: pull,
      refreshSettings: async () => {
        await companySettingsService.updateLocalFromRemote({
          feature_flags: { allow_pos_stock_edit: false },
        });
      },
      now: () => clock,
    });

    await runtime.orchestrator.run("boot");

    expect(companySettingsService.getSettings().allow_pos_stock_edit).toBe(false);
  });
});