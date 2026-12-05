import { describe, it, expect, beforeEach, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { SyncRuntime, PHASE_TYPES } from "./syncRuntime";
import { PHASE_ORDER } from "./syncOrchestrator";
import type { PullClient, PullResponse } from "./deltaPullService";
import type { Notice } from "./noticeChannel";

function pullClient(): PullClient & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    pull: async (_storeId, _cursors, types) => {
      calls.push([...(types ?? [])]);
      const changes: PullResponse["changes"] = {};
      for (const type of types ?? []) {
        changes[type] = { rows: [], next_cursor: 0, has_more: false } as PullResponse["changes"][string];
      }
      return { epoch: 1, changes };
    },
  };
}

describe("Sync runtime (SYNC-105/110 / T6.1, T6.2, ONL-004)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
  });

  it("has no push phase — a run only walks the pulls", () => {
    expect(PHASE_ORDER).toEqual(["critical", "masters", "documents", "derived"]);
  });

  it("pulls the critical masters before the rest", async () => {
    const order: string[] = [];
    const client = pullClient();
    const pull = client.pull.bind(client);
    client.pull = async (...args) => {
      order.push(`pull:${(args[2] ?? []).join(",")}`);
      return pull(...args);
    };

    const runtime = new SyncRuntime({ storeId: "1", pullClient: client });
    await runtime.orchestrator.run("manual");

    expect(order).toEqual([
      `pull:${PHASE_TYPES.critical.join(",")}`,
      `pull:${PHASE_TYPES.masters.join(",")}`,
    ]);
  });

  it("records a failed pull but still runs the phases after it", async () => {
    const client = pullClient();
    const pull = client.pull.bind(client);
    client.pull = async (storeId, cursors, types, epoch) => {
      if (types?.includes("product")) throw new Error("503 Service Unavailable");
      return pull(storeId, cursors, types, epoch);
    };

    const runtime = new SyncRuntime({ storeId: "1", pullClient: client });
    const result = await runtime.orchestrator.run("manual");

    expect(result.failures).toEqual([{ phase: "critical", error: "503 Service Unavailable" }]);
    expect(client.calls).toContainEqual(PHASE_TYPES.masters);
  });

  it("wakes the pipeline when the notice sequence moves", async () => {
    const client = pullClient();
    const notices: Notice[] = [
      { epoch: 1, seq: 10 },
      { epoch: 1, seq: 10 },
      { epoch: 1, seq: 11 },
    ];
    const runtime = new SyncRuntime({
      storeId: "1",
      pullClient: client,
      noticeFetch: async () => notices.shift() ?? { epoch: 1, seq: 11 },
    });

    const channel = runtime.noticeChannel();
    await channel.pollOnce();
    await channel.pollOnce();
    expect(client.calls).toHaveLength(0);

    await channel.pollOnce();
    await vi.waitFor(() => expect(client.calls).toContainEqual(PHASE_TYPES.critical));
  });

  it("manual sync routes through the same single-flight orchestrator", async () => {
    const client = pullClient();
    const runtime = new SyncRuntime({ storeId: "1", pullClient: client });

    await Promise.all([runtime.triggers.syncNow(), runtime.triggers.online()]);

    expect(client.calls.filter((types) => types.includes("product"))).toHaveLength(1);
  });

  it("tells the badge when a run starts and what it ended with", async () => {
    const client = pullClient();
    const started: string[] = [];
    const ended: string[] = [];
    const runtime = new SyncRuntime({
      storeId: "1",
      pullClient: client,
      onRunStart: (trigger) => started.push(trigger),
      onRun: (result) => ended.push(result.trigger),
    });

    await runtime.orchestrator.run("manual");

    expect(started).toEqual(["manual"]);
    expect(ended).toEqual(["manual"]);
  });
});
