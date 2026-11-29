import { describe, it, expect, vi } from "vitest";
import { retryDelayMs, fetchWithSyncRetry } from "./syncBackoff";

/**
 * SYNC-005 / T8.3 — a throttled till backs off with jitter and tries once, so a
 * fleet of counters answering one 429 never retries in lockstep.
 */
describe("sync backoff", () => {
  it("honours Retry-After and spreads callers around it", () => {
    expect(retryDelayMs("2", () => 0)).toBe(1600);
    expect(retryDelayMs("2", () => 1)).toBe(2400);
    expect(retryDelayMs("2", () => 0.5)).toBe(2000);
  });

  it("uses a jittered default when the server names no delay", () => {
    expect(retryDelayMs(null, () => 0)).toBe(4000);
    expect(retryDelayMs(null, () => 1)).toBe(6000);
  });

  it("retries a 429 once after the named delay, then returns the answer", async () => {
    const sleeps: number[] = [];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 429, headers: { "Retry-After": "1" } }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));

    const res = await fetchWithSyncRetry("https://example.test/api/sync/pull", {}, {
      fetchFn: fetchMock,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([1000]);
  });

  it("does not retry an ordinary success or a server fault", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 500 }));
    const res = await fetchWithSyncRetry("https://example.test/x", {}, { fetchFn: fetchMock });
    expect(res.status).toBe(500);

    const okMock = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 200 }));
    await fetchWithSyncRetry("https://example.test/x", {}, { fetchFn: okMock });
    expect(okMock).toHaveBeenCalledTimes(1);
  });

  it("gives up when the retry is throttled too", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 429 }));
    const res = await fetchWithSyncRetry("https://example.test/x", {}, {
      fetchFn: fetchMock,
      sleep: async () => {},
    });

    expect(res.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});