import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const API = "https://api.example.test";

vi.mock("../../config/env", () => ({
  getResolvedApiBaseUrl: () => API,
  getCandidateApiUrls: () => [API],
}));

vi.mock("./storeDeviceService", () => ({
  storeDeviceService: {
    getDeviceAuthHeaders: async () => ({
      "X-Device-Token": "lsd_previous_counter",
      "X-Device-UUID": "dev_previous",
      "X-Store-Id": "7",
      "Store-Id": "7",
    }),
  },
}));

describe("counter request identity", () => {
  let nativeFetch: typeof window.fetch;
  let seen: Array<Record<string, string>>;

  beforeEach(async () => {
    vi.resetModules();
    nativeFetch = window.fetch;
    seen = [];
    window.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ ...((init?.headers as Record<string, string>) ?? {}) });
      return new Response("{}", { status: 200 });
    }) as typeof window.fetch;

    const { installCounterRequestIdentity } = await import("./counterRequestIdentity");
    installCounterRequestIdentity();
  });

  afterEach(() => {
    window.fetch = nativeFetch;
  });

  it("signs an ordinary counter call with this machine's counter", async () => {
    await window.fetch(`${API}/api/bills`, { headers: { Accept: "application/json" } });

    expect(seen[0]["X-Device-Token"]).toBe("lsd_previous_counter");
    expect(seen[0]["X-Store-Id"]).toBe("7");
  });

  it("CNT-006: sends a claim as the code alone, without the counter held before", async () => {
    await window.fetch(`${API}/api/counters/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ code: "LAM-C02-X", device_uuid: "dev_new" }),
    });

    expect(seen[0]).toEqual({ "Content-Type": "application/json", Accept: "application/json" });
  });
});
