import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { RemoteSyncManager } from "./remoteSyncManager";
import { cloudDeltaSyncService } from "./cloudDeltaSyncService";
import { syncQueueService } from "./syncQueueService";
import { invoicePullService } from "./invoicePullService";

/**
 * The SSE stream carries a bill another counter wrote only while it is connected. The
 * reports read the till's own book, so the 10-second beat now asks for the bills the
 * store touched since its last beat — otherwise a second counter's bills were missing
 * from the register until someone opened one of them.
 */
const pullResult = (overrides: Record<string, unknown> = {}) => ({
  ok: true,
  status: 200,
  invoices: [],
  page: 1,
  lastPage: 1,
  total: 0,
  totalStoreInvoices: 0,
  ingested: 0,
  skipped: 0,
  latestUpdatedAt: "2026-11-28T08:00:00.000Z",
  ...overrides,
});

describe("remoteSyncManager.pollInvoiceDelta", () => {
  let manager: RemoteSyncManager;
  let pull: ReturnType<typeof vi.spyOn>;
  const setOnline = (value: boolean) =>
    Object.defineProperty(window.navigator, "onLine", { value, configurable: true });

  beforeEach(() => {
    vi.restoreAllMocks();
    manager = new RemoteSyncManager();
    window.localStorage.clear();
    pull = vi
      .spyOn(invoicePullService, "pullServerInvoices")
      .mockResolvedValue(pullResult() as any);
    setOnline(true);
  });

  afterEach(() => {
    manager.stopAll();
    window.localStorage.clear();
  });

  it("mirrors the store's bills, asking first for the last week", async () => {
    window.localStorage.setItem("lamsuite_active_store_id", "7");

    await manager.pollInvoiceDelta();

    expect(pull).toHaveBeenCalledTimes(1);
    const req = pull.mock.calls[0][0] as { storeId: string; updatedSince: string };
    expect(req.storeId).toBe("7");
    const age = Date.now() - new Date(req.updatedSince).getTime();
    expect(age).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
    expect(window.localStorage.getItem("lamsuite_invoice_poll_watermark")).toBe(
      "2026-11-28T08:00:00.000Z"
    );
  });

  it("resumes from the watermark the last beat reached", async () => {
    window.localStorage.setItem("lamsuite_active_store_id", "7");
    window.localStorage.setItem(
      "lamsuite_invoice_poll_watermark",
      "2026-11-27T12:00:00.000Z"
    );

    await manager.pollInvoiceDelta();

    expect((pull.mock.calls[0][0] as { updatedSince: string }).updatedSince).toBe(
      "2026-11-27T12:00:00.000Z"
    );
  });

  it("stays quiet until a store is open", async () => {
    await manager.pollInvoiceDelta();
    expect(pull).not.toHaveBeenCalled();
  });

  it("does not hammer the server while the till is offline", async () => {
    window.localStorage.setItem("lamsuite_active_store_id", "7");
    setOnline(false);

    await manager.pollInvoiceDelta();

    expect(pull).not.toHaveBeenCalled();
  });

  it("keeps the old watermark when the server refuses the pull", async () => {
    window.localStorage.setItem("lamsuite_active_store_id", "7");
    window.localStorage.setItem("lamsuite_invoice_poll_watermark", "2026-11-20T00:00:00.000Z");
    pull.mockResolvedValue(pullResult({ ok: false, status: 401, latestUpdatedAt: null }) as any);

    await manager.pollInvoiceDelta();

    expect(window.localStorage.getItem("lamsuite_invoice_poll_watermark")).toBe(
      "2026-11-20T00:00:00.000Z"
    );
  });

  it("runs beside the catalog poll on the same beat", async () => {
    window.localStorage.setItem("lamsuite_active_store_id", "7");
    vi.spyOn(cloudDeltaSyncService, "pullMasterDelta").mockResolvedValue({
      success: true,
      appliedProducts: 0,
      appliedBatches: 0,
      appliedParties: 0,
      newWatermark: 1,
      lastResetAt: null,
      resetProducts: false,
      resetCustomers: false,
    });
    vi.spyOn(syncQueueService, "processQueue").mockResolvedValue(undefined as any);
    vi.useFakeTimers();

    try {
      manager.startPollingFallback("http://127.0.0.1:8010");
      expect(pull).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(10_000);
      expect(pull).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(10_000);
      expect(pull).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});