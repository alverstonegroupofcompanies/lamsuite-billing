import { describe, it, expect } from "vitest";
import { SyncOrchestrator, type SyncPhase } from "./syncOrchestrator";

/**
 * SYNC-105 / T3.5: the boot pipeline runs in a fixed order; billing waits only
 * for the critical phase, and a phase that is already running is not started twice.
 */
describe("SyncOrchestrator", () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => { resolve = r; });
    return { promise, resolve };
  };

  it("runs the phases in boot order", async () => {
    const started: SyncPhase[] = [];
    const orch = new SyncOrchestrator({
      runPhase: async (phase) => { started.push(phase); },
    });

    await orch.boot();

    expect(started).toEqual(["critical", "masters", "documents", "derived"]);
  });

  it("lets billing start once the critical phase is done, without waiting for masters", async () => {
    const masters = deferred();
    let criticalDone = false;
    const orch = new SyncOrchestrator({
      runPhase: async (phase) => {
        if (phase === "critical") criticalDone = true;
        if (phase === "masters") await masters.promise;
      },
    });

    const booting = orch.boot();
    await orch.billingReady();

    expect(criticalDone).toBe(true);
    expect(orch.currentPhase()).not.toBe("critical");

    masters.resolve();
    await booting;
  });

  it("coalesces a second trigger while the pipeline is still running", async () => {
    const gate = deferred();
    let mastersRuns = 0;
    const orch = new SyncOrchestrator({
      runPhase: async (phase) => {
        if (phase === "critical") await gate.promise;
        if (phase === "masters") mastersRuns++;
      },
    });

    const first = orch.boot();
    const second = orch.run("notice");
    gate.resolve();
    await Promise.all([first, second]);

    expect(mastersRuns).toBe(1);
    expect(orch.lastTrigger()).toBe("boot");
  });

  it("keeps going after a phase fails and reports the failure", async () => {
    const done: SyncPhase[] = [];
    const orch = new SyncOrchestrator({
      runPhase: async (phase) => {
        if (phase === "masters") throw new Error("503 Service Unavailable");
        done.push(phase);
      },
    });

    const result = await orch.boot();

    expect(done).toEqual(["critical", "documents", "derived"]);
    expect(result.failures).toEqual([{ phase: "masters", error: "503 Service Unavailable" }]);
  });

  it("announces a run at its start, once, and not to a trigger it coalesced", async () => {
    const gate = deferred();
    const started: string[] = [];
    const orch = new SyncOrchestrator({
      runPhase: async (phase) => {
        if (phase === "critical") await gate.promise;
      },
      onRunStart: (trigger) => started.push(trigger),
    });

    const first = orch.boot();
    const second = orch.run("manual");
    gate.resolve();
    await Promise.all([first, second]);

    expect(started).toEqual(["boot"]);
  });

  it("reports each run's outcome so the badge can follow it", async () => {
    const seen: string[] = [];
    const orch = new SyncOrchestrator({
      runPhase: async (phase) => {
        if (phase === "masters") throw new Error("timeout");
      },
      onResult: (result) => seen.push(result.trigger + ":" + result.failures.length),
    });

    await orch.boot();
    await orch.run("notice");

    expect(seen).toEqual(["boot:1", "notice:1"]);
  });
});