import { describe, expect, it, vi } from "vitest";
import {
  ConnectionMonitor,
  connectionRetryDelay,
  RETRY_MAX_MS,
} from "./connectionBackoff";
import { ConnectionStore } from "./connectionStore";
import type { ServerHealth } from "./serverHealth";

/**
 * T3.4 — a jittered ladder 1 s → 30 s, and the first answer (however slow)
 * resumes billing instead of treating latency as absence.
 */
function health(state: ServerHealth["state"], latencyMs: number | null = null): ServerHealth {
  return { state, latencyMs, checkedAt: 1, error: state === "offline" ? "down" : null };
}

function harness(results: ServerHealth[]) {
  const store = new ConnectionStore();
  const calls: Array<{ fn: () => void; ms: number }> = [];
  let index = 0;

  const monitor = new ConnectionMonitor({
    probe: async () => results[Math.min(index++, results.length - 1)],
    store,
    schedule: (fn, ms) => {
      calls.push({ fn, ms });
      return calls.length;
    },
    cancel: () => {},
    random: () => 0.5,
    healthyIntervalMs: 15000,
  });

  return { store, calls, monitor };
}

describe("connection backoff", () => {
  it("doubles from one second and caps at thirty, with jitter", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((n) => connectionRetryDelay(n, () => 0.5))).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000,
    ]);

    expect([0, 1, 5].map((n) => connectionRetryDelay(n, () => 0))).toEqual([800, 1600, 24000]);
    expect([0, 1, 5].map((n) => connectionRetryDelay(n, () => 1))).toEqual([1200, 2400, 30000]);
    expect(connectionRetryDelay(6, () => 1)).toBe(RETRY_MAX_MS);
  });

  it("backs off while the server is absent and reports it offline", async () => {
    const { store, calls, monitor } = harness([health("offline"), health("offline"), health("offline")]);

    monitor.start();
    await vi.waitFor(() => expect(store.get().state).toBe("offline"));
    expect(calls.map((c) => c.ms)).toEqual([1000]);
    expect(store.serverActionsBlocked()).toBe(true);

    calls[0].fn();
    await vi.waitFor(() => expect(calls.length).toBe(2));
    expect(calls.map((c) => c.ms)).toEqual([1000, 2000]);

    calls[1].fn();
    await vi.waitFor(() => expect(calls.length).toBe(3));
    expect(calls.map((c) => c.ms)).toEqual([1000, 2000, 4000]);

    monitor.stop();
  });

  it("resumes at the healthy interval on the first answer and resets the ladder", async () => {
    const { store, calls, monitor } = harness([health("offline"), health("slow", 2200), health("offline")]);

    monitor.start();
    await vi.waitFor(() => expect(store.get().state).toBe("offline"));
    expect(calls[0].ms).toBe(1000);

    calls[0].fn();
    await vi.waitFor(() => expect(store.get().state).toBe("slow"));

    // Slow is a reachable server: billing stays open, and the next probe is
    // back on the healthy clock rather than a retry ladder.
    expect(store.serverActionsBlocked()).toBe(false);
    expect(calls[1].ms).toBe(15000);

    // A later failure starts again from one second, not from the old ladder.
    calls[1].fn();
    await vi.waitFor(() => expect(store.get().state).toBe("offline"));
    expect(calls[2].ms).toBe(1000);

    monitor.stop();
  });

  it("does not stack probes: a slow check answers the next caller with the same run", async () => {
    let release!: (value: ServerHealth) => void;
    const probe = vi.fn(() => new Promise<ServerHealth>((resolve) => (release = resolve)));
    const monitor = new ConnectionMonitor({ probe, store: new ConnectionStore() });

    const first = monitor.checkNow();
    const second = monitor.checkNow();
    expect(second).toBe(first);

    release(health("online", 120));
    await first;
    expect(probe).toHaveBeenCalledTimes(1);
  });
});
