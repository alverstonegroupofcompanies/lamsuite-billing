import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  completeUpgradeWipe,
  flushPendingChanges,
  probeLegacyInstall,
  type LegacyPendingItem,
  type UpgradeBridge,
} from "./upgradeFlushService";

describe("upgradeFlushService (UPG-001..004)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem("lamsuite_pref_theme", "dark");
    window.localStorage.setItem("legacy_business_cache", "stale-products");
  });

  it("completes cleanly when an old install has no waiting items", async () => {
    const wipeMock = vi.fn().mockResolvedValue({ wiped: true, removed: ["lamsuite.db"] });
    const bridge: UpgradeBridge = {
      probeLegacyDb: async () => ({ hasLegacyDb: true, dbPath: "/app/lamsuite.db", pendingItems: [] }),
      wipeLegacyFiles: wipeMock,
    };

    const probe = await probeLegacyInstall(bridge);
    const report = await flushPendingChanges(probe.pendingItems, vi.fn());
    const wiped = await completeUpgradeWipe(bridge, report);

    expect(report.allSucceeded).toBe(true);
    expect(wiped.wiped).toBe(true);
    expect(wipeMock).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem("lamsuite_pref_theme")).toBe("dark");
    expect(window.localStorage.getItem("legacy_business_cache")).toBeNull();
  });

  it("pushes waiting items with original idempotency keys before wiping", async () => {
    const wipeMock = vi.fn().mockResolvedValue({ wiped: true, removed: ["lamsuite.db"] });
    const bridge: UpgradeBridge = {
      probeLegacyDb: async () => ({
        hasLegacyDb: true,
        dbPath: "/app/lamsuite.db",
        pendingItems: [
          {
            id: "q1",
            idempotency_key: "orig-idem-key-1",
            entity_type: "invoice",
            action: "create",
            payload: { grand_total: 100 },
          },
        ],
      }),
      wipeLegacyFiles: wipeMock,
    };

    const sentKeys: string[] = [];
    const probe = await probeLegacyInstall(bridge);
    const report = await flushPendingChanges(probe.pendingItems, async (item: LegacyPendingItem) => {
      sentKeys.push(item.idempotency_key);
      return { ok: true, status: "accepted" };
    });

    expect(sentKeys).toEqual(["orig-idem-key-1"]);
    expect(report.allSucceeded).toBe(true);
    expect(report.pushed).toBe(1);

    await completeUpgradeWipe(bridge, report);
    expect(wipeMock).toHaveBeenCalledTimes(1);
  });

  it("aborts wipe and preserves local data if any waiting item fails to push", async () => {
    const wipeMock = vi.fn();
    const bridge: UpgradeBridge = {
      probeLegacyDb: async () => ({
        hasLegacyDb: true,
        dbPath: "/app/lamsuite.db",
        pendingItems: [
          {
            id: "q2",
            idempotency_key: "orig-idem-key-2",
            entity_type: "invoice",
            action: "create",
            payload: { grand_total: 250 },
          },
        ],
      }),
      wipeLegacyFiles: wipeMock,
    };

    const probe = await probeLegacyInstall(bridge);
    const report = await flushPendingChanges(probe.pendingItems, async () => {
      throw new Error("Server returned 500");
    });

    expect(report.allSucceeded).toBe(false);
    expect(report.failed).toBe(1);
    await expect(completeUpgradeWipe(bridge, report)).rejects.toThrow("UPGRADE_ABORTED_UNFLUSHED_ITEMS");
    expect(wipeMock).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("legacy_business_cache")).toBe("stale-products");
  });
});
