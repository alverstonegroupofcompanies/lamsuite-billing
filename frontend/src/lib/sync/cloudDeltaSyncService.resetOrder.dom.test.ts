import { describe, it, expect, beforeEach, vi } from "vitest";
import { CloudDeltaSyncService } from "./cloudDeltaSyncService";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { storeRegistryService } from "../auth/storeRegistryService";

/**
 * The server answers a pull with the store as it is now, and that same payload
 * carries the reset notice the till cleared its database for. Applying the
 * notice after the ingest deleted the products, batches and parties the pull had
 * just written, so a store that was reset and then re-imported stayed empty on
 * every boot.
 */
describe("pullMasterDelta applies a reset before it ingests", () => {
  const order: string[] = [];

  const payload = () => ({
    watermark: 1795000000000,
    store_id: "7",
    last_reset_at: "2026-11-26T15:18:56+05:30",
    last_reset_options: { reset_products: true, reset_customers: true },
    sync_events: [],
    products: [
      { id: "p_1", name: "Crocin 650", mrp: 30, sel_rate: 28, gst_percent: 12 },
      { id: "p_2", name: "Dolo 650", mrp: 35, sel_rate: 33, gst_percent: 12 },
      { id: "p_3", name: "Paracetamol", mrp: 20, sel_rate: 18, gst_percent: 12 },
    ],
    batches: [
      { id: "b_1", product_id: "p_1", stock_qty: 40 },
      { id: "b_2", product_id: "p_2", stock_qty: 60 },
    ],
    parties: [],
  });

  beforeEach(() => {
    order.length = 0;
    getMockDatabase().reset();
    getMockDatabase().setStore("7");
    window.localStorage.setItem("lamsuite_active_store_id", "7");
    sqliteStorage.getActiveStoreId();
  });

  it("leaves the pulled catalog in the database", async () => {
    // A real wipe clears the catalog, so the mock does too: only the ordering
    // decides whether the payload survives.
    vi.spyOn(storeRegistryService, "applyRemoteResetOnce").mockImplementation(async () => {
      order.push("reset");
      await sqliteStorage.clearTable("products");
      await sqliteStorage.clearTable("product_batches");
      return true;
    });

    const result = await new CloudDeltaSyncService().pullMasterDelta({
      fetchMasterDeltas: async () => {
        order.push("fetch");
        return payload();
      },
    });

    expect(result).toMatchObject({ success: true, appliedProducts: 3, appliedBatches: 2 });
    expect(order).toEqual(["fetch", "reset"]);
    expect((await sqliteStorage.findAll("products")).length).toBe(3);
    expect((await sqliteStorage.findAll("product_batches")).length).toBe(2);
  });

  it("shares one pull across the boot burst", async () => {
    vi.spyOn(storeRegistryService, "applyRemoteResetOnce").mockResolvedValue(true);
    let pulls = 0;
    const service = new CloudDeltaSyncService();
    const apiClient = {
      fetchMasterDeltas: async () => {
        pulls += 1;
        return payload();
      },
    };

    const [first, second, third] = await Promise.all([
      service.pullMasterDelta(apiClient),
      service.pullMasterDelta(apiClient),
      service.pullMasterDelta(apiClient),
    ]);

    expect(pulls).toBe(1);
    expect(second).toBe(first);
    expect(third).toBe(first);

    // The next burst pulls again rather than replaying a finished request.
    await service.pullMasterDelta(apiClient);
    expect(pulls).toBe(2);
  });
});
