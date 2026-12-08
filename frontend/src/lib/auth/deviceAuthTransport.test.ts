import { describe, it, expect, beforeEach, vi } from "vitest";
import { apiRequest, clearRequestDiagnostics, getLastAuthError, getRecentRequests, ServerRefusal } from "../data/transport";
import { invokeCommand, registerMockHandler, resetMockHandlers } from "../ipc/ipcBridge";
import { storeRegistryService } from "./storeRegistryService";
import { storeDeviceService } from "./storeDeviceService";
import { consumeSessionExpiredNotice, handleDeviceAuthFailure } from "./deviceAuthFailure";

describe("Device auth transport & 401 handling", () => {
  beforeEach(() => {
    resetMockHandlers();
    storeDeviceService.clearProfileCache();
    clearRequestDiagnostics();
    vi.restoreAllMocks();
  });

  it("refuses a claim before opening the store when the vault loses the token", async () => {
    // The Windows keyring mock: every write succeeds, every read finds nothing.
    registerMockHandler("secure_store_set", () => ({ success: true }));
    registerMockHandler("secure_store_get", () => null);
    const opened = vi.fn();
    const unsubscribe = storeRegistryService.onRegistryChange(opened);

    await expect(
      storeRegistryService.registerStore(
        { store_id: "41", store_name: "Lost Vault", counter_id: "cntr_1", counter_name: "C1" } as any,
        { deviceToken: "lsd_lost", refreshToken: "" }
      )
    ).rejects.toThrow("Could not save the counter credential");

    unsubscribe();
    expect(opened).not.toHaveBeenCalled();
  });

  it("attaches X-Device-Token centrally on apiRequest", async () => {
    await invokeCommand("secure_store_set", { key: "device_token", value: "lsd_central_token_123" });
    await invokeCommand("secure_store_set", {
      key: "store_device_profile",
      value: JSON.stringify({
        device_id: "cntr_1",
        device_uuid: "dev_uuid_1",
        store_id: "1",
        is_active: true,
      }),
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ net_sales: 100 }),
    });

    await apiRequest({
      method: "GET",
      path: "/api/dashboard/metrics",
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    const [, init] = fetchMock.mock.calls[0];
    const headers = init.headers as Record<string, string>;
    expect(headers["X-Device-Token"]).toBe("lsd_central_token_123");
    expect(headers["X-Store-Id"]).toBe("1");
    expect(getRecentRequests()[0]).toMatchObject({
      method: "GET",
      path: "/api/dashboard/metrics",
      status: 200,
      hasDeviceToken: true,
    });
  });

  it("records 401 details and resets workstation with session expired notice", async () => {
    await invokeCommand("secure_store_set", {
      key: "store_device_profile",
      value: JSON.stringify({
        device_id: "cntr_1",
        device_uuid: "dev_uuid_1",
        store_id: "1",
        is_active: true,
      }),
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({
        success: false,
        error: "DEVICE_AUTH_FAILED",
        message: "Device authentication token is required.",
      }),
    });

    await expect(
      apiRequest({
        method: "GET",
        path: "/api/dashboard/metrics",
        fetchFn: fetchMock as unknown as typeof fetch,
      })
    ).rejects.toBeInstanceOf(ServerRefusal);

    expect(getLastAuthError()).toMatchObject({
      status: 401,
      path: "/api/dashboard/metrics",
      message: "Device authentication token is required.",
    });

    const failure = await handleDeviceAuthFailure();
    expect(failure.locked).toBe(true);
    expect(consumeSessionExpiredNotice()).toBe("Counter session expired, sign in again");
  });

  it("keeps the counter signed in when a background request returns 401 unauthenticated", async () => {
    await invokeCommand("secure_store_set", { key: "device_token", value: "lsd_live_token" });
    await invokeCommand("secure_store_set", {
      key: "store_device_profile",
      value: JSON.stringify({
        device_id: "cntr_1",
        device_uuid: "dev_uuid_1",
        store_id: "1",
        is_active: true,
      }),
    });

    const result = await handleDeviceAuthFailure({
      background: true,
      status: 401,
      body: { code: "unauthenticated", message: "Transient unauthenticated" },
    });

    expect(result.locked).toBe(false);
    expect(await invokeCommand("secure_store_get", { key: "device_token" })).toBe("lsd_live_token");
  });
});
