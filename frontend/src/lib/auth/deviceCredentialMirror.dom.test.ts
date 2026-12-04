import { describe, it, expect, beforeEach, vi } from "vitest";
import { storeRegistryService } from "./storeRegistryService";
import { storeDeviceService, type StoreDeviceProfile } from "./storeDeviceService";
import { sqliteStorage, getMockDatabase } from "../db/sqliteStorage";
import { resetMockHandlers, invokeCommand } from "../ipc/ipcBridge";
import { buildSyncHeaders } from "../sync/syncRuntime";

/**
 * CNT-008: the flat `device_token`/`store_device_profile` pair is only a mirror
 * of the store the till is standing in; the store's own key is the durable
 * copy. A mirror lost to a reset or a half-written claim used to leave sync
 * sending anonymous reads — the server answers those 401 "Device
 * authentication token is required." until the next claim or store switch.
 */
function profileFor(storeId: string, counterCode = "C02"): StoreDeviceProfile {
  return {
    device_id: `cntr_${storeId}`,
    device_uuid: `uuid_${storeId}`,
    device_name: "Main Counter",
    store_id: storeId,
    store_name: `Store ${storeId}`,
    store_code: `S${storeId}`,
    counter_id: `cntr_${storeId}`,
    counter_name: "Main Counter",
    counter_code: counterCode,
    is_hub: true,
    license_plan: "Pro",
    license_status: "active",
    license_expires_at: "2027-12-31",
    registered_at: Date.now(),
    is_active: true,
  };
}

describe("The counter credential mirror (CNT-008)", () => {
  beforeEach(() => {
    resetMockHandlers();
    sqliteStorage.registerMockIpcHandlers();
    getMockDatabase().reset();
    window.localStorage.clear();
    storeDeviceService.clearProfileCache();
    const reg = storeRegistryService.getRegistry();
    reg.stores = [];
    reg.active_store_id = null;
    reg.auto_open_last = true;
  });

  it("restores on boot the mirror a reset cleared, so sync is not anonymous", async () => {
    await storeRegistryService.registerStore(profileFor("7"), { deviceToken: "tok_c02", refreshToken: "" });
    await invokeCommand("secure_store_delete", { key: "device_token" });
    await invokeCommand("secure_store_delete", { key: "store_device_profile" });

    await storeRegistryService.loadRegistry();

    expect(await invokeCommand("secure_store_get", { key: "device_token" })).toBe("tok_c02");
    expect(await invokeCommand("secure_store_get", { key: "store_device_profile" })).toContain("uuid_7");
  });

  it("puts the mirror back in the store's own key when that key went missing", async () => {
    await storeRegistryService.registerStore(profileFor("7"), { deviceToken: "tok_c02", refreshToken: "" });
    await invokeCommand("secure_store_delete", { key: "store:7:device_token" });
    await invokeCommand("secure_store_delete", { key: "store:7:profile" });

    await storeRegistryService.loadRegistry();

    expect(await invokeCommand("secure_store_get", { key: "store:7:device_token" })).toBe("tok_c02");
    expect(await invokeCommand("secure_store_get", { key: "store:7:profile" })).toContain("uuid_7");
  });

  it("never hands another store's credential to the open store", async () => {
    await storeRegistryService.registerStore(profileFor("store_alpha", "C01"), {
      deviceToken: "tok_a",
      refreshToken: "",
    });
    await storeRegistryService.registerStore(profileFor("store_beta", "C01"), {
      deviceToken: "tok_b",
      refreshToken: "",
    });

    // Beta is open, but Beta's own credential is gone while the mirror names
    // Alpha: that credential is Alpha's and must not be copied across.
    await storeRegistryService.switchActiveStore("store_beta", true);
    await invokeCommand("secure_store_delete", { key: "store:store_beta:device_token" });
    await invokeCommand("secure_store_delete", { key: "store:store_beta:profile" });
    await invokeCommand("secure_store_set", {
      key: "store_device_profile",
      value: JSON.stringify(profileFor("store_alpha", "C01")),
    });
    await invokeCommand("secure_store_set", { key: "device_token", value: "tok_a" });

    await storeRegistryService.loadRegistry();

    expect(await invokeCommand("secure_store_get", { key: "store:store_beta:device_token" })).toBeNull();
    expect(await invokeCommand("secure_store_get", { key: "device_token" })).toBeNull();
  });

  it("takes sync headers from the open store's key when the mirror is missing", async () => {
    await invokeCommand("secure_store_set", { key: "store:7:device_token", value: "tok_c02" });
    await invokeCommand("secure_store_set", {
      key: "store:7:profile",
      value: JSON.stringify(profileFor("7")),
    });
    window.localStorage.setItem("lamsuite_active_store_id", "7");

    const headers = await buildSyncHeaders("7");

    expect(headers["X-Device-Token"]).toBe("tok_c02");
    expect(headers["X-Device-UUID"]).toBe("uuid_7");
    expect(headers["X-Store-Id"]).toBe("7");
  });

  it("takes sync headers from the storeId hint even when localStorage has no active store id", async () => {
    await invokeCommand("secure_store_set", { key: "store:7:device_token", value: "tok_c02" });
    await invokeCommand("secure_store_set", {
      key: "store:7:profile",
      value: JSON.stringify(profileFor("7")),
    });

    const headers = await buildSyncHeaders("7");

    expect(headers["X-Device-Token"]).toBe("tok_c02");
    expect(headers["X-Device-UUID"]).toBe("uuid_7");
    expect(headers["X-Store-Id"]).toBe("7");
  });

  it("validates session from the store's own key when the flat device_token mirror is missing", async () => {
    await invokeCommand("secure_store_set", { key: "store:7:device_token", value: "tok_c02" });
    await invokeCommand("secure_store_set", {
      key: "store_device_profile",
      value: JSON.stringify(profileFor("7")),
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ valid: true, status: "active" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    try {
      const result = await storeDeviceService.validateDeviceSession();
      expect(result).toEqual({ valid: true });
      const validateCall = fetchSpy.mock.calls.find(([url]) => String(url).includes("/api/devices/validate"));
      expect(validateCall).toBeDefined();
      const init = validateCall?.[1];
      expect((init?.headers as Record<string, string>)["X-Device-Token"]).toBe("tok_c02");
      expect(await invokeCommand("secure_store_get", { key: "device_token" })).toBe("tok_c02");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
