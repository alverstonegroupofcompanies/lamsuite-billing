import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { RemoteSyncManager } from "./remoteSyncManager";
import { cloudDeltaSyncService } from "./cloudDeltaSyncService";
import { syncQueueService } from "./syncQueueService";
import { DeviceAuthError } from "../auth/deviceAuthFailure";

/**
 * The SSE notice is the fast path for a masters change, but a stream that never
 * connected or dropped mid-session leaves the till on the 10-second poll — which
 * only pushed bills. A rate changed in the panel then reached a running counter no
 * sooner than its next restart.
 */
describe("remoteSyncManager.pollMasterDelta", () => {
  let manager: RemoteSyncManager;
  let pull: ReturnType<typeof vi.spyOn>;
  const setOnline = (value: boolean) =>
    Object.defineProperty(window.navigator, "onLine", { value, configurable: true });

  beforeEach(() => {
    vi.restoreAllMocks();
    manager = new RemoteSyncManager();
    pull = vi.spyOn(cloudDeltaSyncService, "pullMasterDelta").mockResolvedValue({
      success: true,
      appliedProducts: 0,
      appliedBatches: 0,
      appliedParties: 0,
      newWatermark: 1,
      lastResetAt: null,
      resetProducts: false,
      resetCustomers: false,
    });
    setOnline(true);
  });

  afterEach(() => {
    window.localStorage.clear();
    globalThis.fetch = undefined as any;
  });

  it("pulls the catalog for the store the till has open", async () => {
    window.localStorage.setItem("lamsuite_active_store_id", "7");

    await manager.pollMasterDelta();

    expect(pull).toHaveBeenCalledTimes(1);
    const client = pull.mock.calls[0][0] as { fetchMasterDeltas: (w: number) => Promise<any> };

    // The captured client is the store-scoped one, not a bare unscoped fetch.
    let requestedUrl = "";
    globalThis.fetch = (async (url: any) => {
      requestedUrl = String(url);
      return { ok: true, status: 200, json: async () => ({ watermark: 1 }) } as any;
    }) as any;
    await client.fetchMasterDeltas(0);
    expect(requestedUrl).toContain("store_id=7");
  });

  it("stays quiet until a store is open", async () => {
    window.localStorage.removeItem("lamsuite_active_store_id");

    await manager.pollMasterDelta();

    expect(pull).not.toHaveBeenCalled();
  });

  it("does not hammer the server while the till is offline", async () => {
    window.localStorage.setItem("lamsuite_active_store_id", "7");
    setOnline(false);

    await manager.pollMasterDelta();

    expect(pull).not.toHaveBeenCalled();
  });

  it("treats an unclaimed workstation as normal, not a warning every beat", async () => {
    window.localStorage.setItem("lamsuite_active_store_id", "7");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    pull.mockRejectedValue(new DeviceAuthError(401, "DEVICE_AUTH_FAILED"));

    await manager.pollMasterDelta();

    expect(warn).not.toHaveBeenCalled();
  });

  it("surfaces a real pull failure", async () => {
    window.localStorage.setItem("lamsuite_active_store_id", "7");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    pull.mockRejectedValue(new Error("Master delta pull HTTP 500: Internal Server Error"));

    await manager.pollMasterDelta();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Master delta poll failed"), expect.anything());
  });

  it("runs on the poll's own beat, not only on an SSE notice", async () => {
    window.localStorage.setItem("lamsuite_active_store_id", "7");
    vi.useFakeTimers();
    vi.spyOn(syncQueueService, "processQueue").mockResolvedValue(undefined as any);

    try {
      manager.startPollingFallback("http://127.0.0.1:8010");
      expect(pull).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(10_000);
      expect(pull).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(10_000);
      expect(pull).toHaveBeenCalledTimes(2);
    } finally {
      manager.stopAll();
      vi.useRealTimers();
    }
  });
});
