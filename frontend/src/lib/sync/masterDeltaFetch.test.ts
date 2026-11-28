import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { DeviceAuthError } from "../auth/deviceAuthFailure";
import { storeDeviceService } from "../auth/storeDeviceService";
import { fetchMasterDeltas, masterDeltaClient } from "./masterDeltaFetch";

/**
 * The 401 that left a migrated store billing against an empty catalog was invisible
 * because every caller sent no credential and swallowed the refusal. These cover the
 * two rules the helper exists to enforce: the counter's token travels, and a refusal
 * surfaces as a thrown error instead of an empty catalog.
 */
describe("masterDeltaFetch", () => {
  const originalFetch = globalThis.fetch;
  let requested: { url: string; headers: Record<string, string> } | null = null;
  const okAnswer = () => ({
    ok: true,
    status: 200,
    statusText: "OK",
    body: { watermark: 1, products: [], batches: [], parties: [] },
  });
  let answer: { ok: boolean; status: number; statusText: string; body: unknown } = okAnswer();

  beforeEach(() => {
    requested = null;
    answer = okAnswer();
    globalThis.fetch = (async (url: any, init: any) => {
      requested = { url: String(url), headers: (init?.headers || {}) as Record<string, string> };
      return {
        ok: answer.ok,
        status: answer.status,
        statusText: answer.statusText,
        json: async () => answer.body,
      };
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const withDeviceToken = (storeId: string, token = "device-token-abc") => {
    vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({
      "X-Device-Token": token,
      "X-Device-UUID": "uuid-1",
      "X-Store-Id": storeId,
    });
  };

  it("sends the counter credential for a server store and scopes the request to it", async () => {
    withDeviceToken("7");

    await fetchMasterDeltas(7, 1234);

    expect(requested!.url).toContain("/api/sync/pull/deltas?since_watermark=1234");
    expect(requested!.url).toContain("store_id=7");
    expect(requested!.headers["X-Device-Token"]).toBe("device-token-abc");
    expect(requested!.headers["X-Store-Id"]).toBe("7");
  });

  it("withholds the token when it belongs to a different store than the one being pulled", async () => {
    withDeviceToken("9");

    await fetchMasterDeltas("7");

    expect(requested!.headers["X-Device-Token"]).toBeUndefined();
    expect(requested!.headers["X-Store-Id"]).toBe("7");
  });

  it("lets a local registry store rely on its token, and refuses the pull with none", async () => {
    withDeviceToken("store_main");
    await fetchMasterDeltas("store_main");
    expect(requested!.headers["X-Device-Token"]).toBe("device-token-abc");
    expect(requested!.url).not.toContain("store_id=");

    requested = null;
    vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({});

    await expect(fetchMasterDeltas("store_main")).rejects.toThrow(/no counter credential/);
    expect(requested).toBeNull();
  });

  it("raises the server's refusal instead of returning an empty catalog", async () => {
    withDeviceToken("7");
    answer = {
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      body: { success: false, error: "DEVICE_AUTH_FAILED", message: "Counter credentials revoked." },
    };

    await expect(fetchMasterDeltas("7")).rejects.toBeInstanceOf(DeviceAuthError);
  });

  it("names the status for a non-auth failure", async () => {
    withDeviceToken("7");
    answer = { ok: false, status: 500, statusText: "Internal Server Error", body: null };

    await expect(fetchMasterDeltas("7")).rejects.toThrow("Master delta pull HTTP 500");
  });

  it("hands cloudDeltaSyncService a client bound to the store it pulled for", async () => {
    withDeviceToken("7");

    await masterDeltaClient("7").fetchMasterDeltas(99);

    expect(requested!.url).toContain("store_id=7");
    expect(requested!.url).toContain("since_watermark=99");
  });
});
