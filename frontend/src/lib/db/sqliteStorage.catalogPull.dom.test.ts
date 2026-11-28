import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "./sqliteStorage";
import { cloudDeltaSyncService } from "../sync/cloudDeltaSyncService";

/**
 * A till whose store was reset cached "catalog wiped" and stopped asking. When the
 * owner re-imported the catalog over that reset, the flag kept the terminal empty.
 * The marker is gone, so every read of an empty catalog asks the server again.
 */
describe("ensureCatalogReady asks the server for an empty catalog", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    getMockDatabase().reset();
    getMockDatabase().setStore("7");
    window.localStorage.setItem("lamsuite_active_store_id", "7");
    sqliteStorage.getActiveStoreId();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
  });

  it("pulls even when a stale wipe marker says the catalog was deliberately emptied", async () => {
    window.localStorage.setItem("catalog_wiped_7", "true");
    const pull = vi.spyOn(cloudDeltaSyncService, "pullMasterDelta").mockResolvedValue({
      success: true,
      appliedProducts: 3,
      appliedBatches: 4,
      appliedParties: 0,
      newWatermark: 1,
      lastResetAt: null,
      resetProducts: false,
      resetCustomers: false,
    });

    const res = await sqliteStorage.ensureCatalogReady("7");

    expect(pull).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ populated: true, count: 3, source: "cloud_sync" });
  });

  it("reports a deliberate reset without caching a marker that blocks the next import", async () => {
    const pull = vi.spyOn(cloudDeltaSyncService, "pullMasterDelta").mockResolvedValue({
      success: true,
      appliedProducts: 0,
      appliedBatches: 0,
      appliedParties: 0,
      newWatermark: 1,
      lastResetAt: "2026-11-26T10:00:00Z",
      resetProducts: true,
      resetCustomers: false,
    });

    const first = await sqliteStorage.ensureCatalogReady("7");
    expect(first.source).toBe("deliberately_empty");

    // The next boot asks again, which is what lets a re-imported catalog arrive.
    pull.mockResolvedValue({
      success: true,
      appliedProducts: 2,
      appliedBatches: 0,
      appliedParties: 0,
      newWatermark: 2,
      lastResetAt: null,
      resetProducts: false,
      resetCustomers: false,
    });
    const second = await sqliteStorage.ensureCatalogReady("7");
    expect(second).toMatchObject({ populated: true, source: "cloud_sync" });
    expect(window.localStorage.getItem("catalog_wiped_7")).toBeNull();
  });

  it("surfaces a refused pull as backend_empty and a warning, not silence", async () => {
    vi.spyOn(cloudDeltaSyncService, "pullMasterDelta").mockRejectedValue(
      new Error("Master delta pull HTTP 401: Unauthorized")
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const res = await sqliteStorage.ensureCatalogReady("7");

    expect(res).toMatchObject({ populated: false, source: "backend_empty" });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("Catalog pull failed for store 7"),
      expect.anything()
    );
  });

  it("leaves a catalog the till already holds alone", async () => {
    await sqliteStorage.insertRecord("products", "p_1", {
      id: "p_1",
      name: "Crocin 650",
      store_id: "7",
      sync_state: "synced",
    });
    const pull = vi.spyOn(cloudDeltaSyncService, "pullMasterDelta");

    const res = await sqliteStorage.ensureCatalogReady("7");

    expect(res).toMatchObject({ populated: false, count: 1, source: "already_populated" });
    expect(pull).not.toHaveBeenCalled();
  });
});
