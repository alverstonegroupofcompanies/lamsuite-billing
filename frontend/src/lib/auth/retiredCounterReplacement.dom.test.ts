import { describe, it, expect, beforeEach } from "vitest";
import { storeRegistryService } from "./storeRegistryService";
import { storeDeviceService, type StoreDeviceProfile } from "./storeDeviceService";
import { resetMockHandlers } from "../ipc/ipcBridge";

/**
 * CNT-008 allows a store one counter on a machine. A counter the owner has
 * retired no longer counts: it is hidden from the shell, so nobody could
 * release it, and the replacement's claim must go through.
 */
function profileFor(counterId: string, counterName: string): StoreDeviceProfile {
  return {
    device_id: counterId,
    device_uuid: "uuid_till",
    device_name: "Till",
    store_id: "1",
    store_name: `Store of ${counterName}`,
    store_code: "STORE-01",
    counter_id: counterId,
    counter_name: counterName,
    counter_code: "C03",
    is_hub: false,
    license_plan: "Pro",
    license_status: "active",
    license_expires_at: "2027-12-31",
    registered_at: Date.now(),
    is_active: true,
  };
}

const claim = (counterId: string, name: string) =>
  storeRegistryService.registerStore(profileFor(counterId, name), {
    deviceToken: `tok_${counterId}`,
    refreshToken: "",
  });

describe("Claiming a counter over a retired one (CNT-008)", () => {
  beforeEach(() => {
    resetMockHandlers();
    window.localStorage.clear();
    storeDeviceService.clearProfileCache();
    const reg = storeRegistryService.getRegistry();
    reg.stores = [];
    reg.active_store_id = null;
  });

  it("refuses a second counter while the first is still held", async () => {
    await claim("cntr_1", "Old Counter");

    await expect(claim("cntr_2", "New Counter")).rejects.toThrow(/already works "Old Counter"/);
  });

  it("replaces a retired counter with the new one", async () => {
    const old = await claim("cntr_1", "Old Counter");
    old.sync_status = "revoked";
    old.disabled_reason = "Counter removed by the owner";

    await claim("cntr_2", "New Counter");

    const stores = storeRegistryService.getStores();
    expect(stores).toHaveLength(1);
    expect(stores[0]).toMatchObject({
      counter_id: "cntr_2",
      counter_name: "New Counter",
      alias: "Store of New Counter",
      sync_status: "synced",
    });
    expect(stores[0].disabled_reason).toBeUndefined();
  });
});
