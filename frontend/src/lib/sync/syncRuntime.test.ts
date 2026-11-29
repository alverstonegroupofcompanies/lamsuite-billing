import { describe, it, expect, beforeEach, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { SyncRuntime, PHASE_TYPES } from "./syncRuntime";
import type { PullClient, PullResponse } from "./deltaPullService";
import type { Notice } from "./noticeChannel";
import type { SyncQueueItem } from "./syncQueueService";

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

function drainer(result: { transportError?: string } = {}) {
  return {
    drain: vi.fn().mockResolvedValue({
      accepted: 0,
      duplicate: 0,
      rejected: 0,
      conflict: 0,
      mergeOffer: 0,
      sent: 0,
      waiting: 0,
      paused: false,
      ...result,
    }),
  };
}

describe("Sync runtime (SYNC-105/110 / T6.1, T6.2)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
  });

  it("pulls critical masters before draining the queue, then the rest", async () => {
    const order: string[] = [];
    const client = pullClient();
    const pull = client.pull.bind(client);
    client.pull = async (...args) => {
      order.push(`pull:${(args[2] ?? []).join(",")}`);
      return pull(...args);
    };
    const drain = drainer();
    drain.drain.mockImplementation(async () => {
      order.push("drain");
      return {
        accepted: 0, duplicate: 0, rejected: 0, conflict: 0, mergeOffer: 0,
        sent: 0, waiting: 0, paused: false,
      };
    });

    const runtime = new SyncRuntime({ storeId: "1", pullClient: client, drainer: drain });
    await runtime.orchestrator.run("manual");

    expect(order).toEqual([
      `pull:${PHASE_TYPES.critical.join(",")}`,
      "drain",
      `pull:${PHASE_TYPES.masters.join(",")}`,
    ]);
  });

  it("records a transport fault as a push-phase failure but still pulls masters", async () => {
    const client = pullClient();
    const runtime = new SyncRuntime({
      storeId: "1",
      pullClient: client,
      drainer: drainer({ transportError: "503 Service Unavailable" }),
    });

    const result = await runtime.orchestrator.run("manual");

    expect(result.failures).toEqual([{ phase: "push", error: "503 Service Unavailable" }]);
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
      drainer: drainer(),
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
    const runtime = new SyncRuntime({ storeId: "1", pullClient: client, drainer: drainer() });

    await Promise.all([runtime.triggers.syncNow(), runtime.triggers.online()]);

    expect(client.calls.filter((types) => types.includes("product"))).toHaveLength(1);
  });

  it("keeps the queue rows untouched when the push phase is not reached", async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    await sqliteStorage.insertRecord("sync_queue", "q1", {
      id: "q1",
      entity_type: "invoice",
      entity_id: "inv-1",
      action: "create",
      payload_json: "{}",
      status: "pending",
      retry_count: 0,
      created_at: 1,
    } satisfies SyncQueueItem as unknown as Record<string, unknown>);

    const client = pullClient();
    const runtime = new SyncRuntime({ storeId: "1", pullClient: client, drainer: drainer() });
    await runtime.orchestrator.run("manual");

    const row = await sqliteStorage.findById<SyncQueueItem>("sync_queue", "q1");
    expect(row?.status).toBe("pending");
  });
});