import { describe, it, expect, vi } from "vitest";
import { SyncTriggers } from "./syncTriggers";

function harness(options = {}) {
  let now = 1_000_000;
  const run = vi.fn().mockResolvedValue(undefined);
  const triggers = new SyncTriggers({ run, now: () => now }, options);
  return {
    triggers,
    run,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("Sync triggers (SYNC-110 / T6.2)", () => {
  it("refreshes when a window returns after being away past the idle limit", async () => {
    const { triggers, run, advance } = harness({ idleMs: 60_000 });

    triggers.visibility(false);
    advance(61_000);
    await triggers.visibility(true);

    expect(run).toHaveBeenCalledWith("focus");
  });

  it("does not refresh for a quick tab switch", async () => {
    const { triggers, run, advance } = harness({ idleMs: 60_000 });

    triggers.visibility(false);
    advance(5_000);
    triggers.visibility(true);

    expect(run).not.toHaveBeenCalled();
  });

  it("runs a safety sync only once the interval has elapsed", async () => {
    const { triggers, run, advance } = harness({ safetyMs: 300_000 });

    await triggers.tick();
    expect(run).toHaveBeenCalledTimes(1);

    advance(120_000);
    triggers.tick();
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);

    advance(200_000);
    await triggers.tick();
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith("interval");
  });

  it("sync now always runs, even shortly after the last sync", async () => {
    const { triggers, run, advance } = harness({ safetyMs: 300_000 });

    await triggers.tick();
    advance(1_000);
    await triggers.syncNow();

    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith("manual");
  });

  it("a second trigger during a run rides the same run instead of starting one", async () => {
    let calls = 0;
    const run = vi.fn().mockImplementation(async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const triggers = new SyncTriggers({ run });

    const first = triggers.online();
    const second = triggers.syncNow();
    const third = triggers.visibility(true);

    expect(second).toBe(first);
    expect(third).not.toBeNull();

    await Promise.all([first, second]);
    expect(calls).toBe(1);

    await triggers.syncNow();
    expect(calls).toBe(2);
  });
});