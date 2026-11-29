import { describe, it, expect, beforeEach, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { QueueV2Drainer } from "./queueV2Drain";
import type { PushV2Client, PushV2Body } from "./pushV2Client";
import type { SyncQueueItem } from "./syncQueueService";

function row(partial: Partial<SyncQueueItem> & { id: string }): SyncQueueItem {
  return {
    entity_type: "invoice",
    entity_id: partial.id,
    action: "create",
    payload_json: JSON.stringify({ external_id: partial.id }),
    status: "pending",
    retry_count: 0,
    created_at: Date.now(),
    queue_id: partial.id,
    ...partial,
  } as SyncQueueItem;
}

async function save(item: SyncQueueItem): Promise<void> {
  await sqliteStorage.insertRecord("sync_queue", item.id, item as unknown as Record<string, unknown>);
}

describe("Queue v2 drain verdicts (SYNC-108 / T4.3, T4.8)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
  });

  it("drains in store order and files each verdict", async () => {
    await save(row({ id: "a", entity_type: "product", entity_id: "p1", store_seq: 1, action: "update" }));
    await save(row({ id: "b", store_seq: 2 }));
    await save(row({ id: "c", store_seq: 3 }));
    await save(row({ id: "d", store_seq: 4, entity_type: "product", entity_id: "p2", action: "update" }));

    const seen: string[] = [];
    const verdicts: Record<string, "accepted" | "duplicate" | "rejected" | "conflict"> = {
      p1: "accepted",
      b: "duplicate",
      c: "rejected",
      p2: "conflict",
    };
    const client: PushV2Client = {
      pushItem: async (item: PushV2Body, key: string) => {
        seen.push(`${key}:${item.entity_id}`);
        const status = verdicts[item.entity_id as string] ?? "accepted";
        return {
          success: true,
          verdict: {
            status,
            entity_type: item.entity_type,
            entity_id: item.entity_id,
            server_version: 2,
            diff: status === "conflict" ? { sel_rate: { local: 80, server: 95 } } : undefined,
            reason: status === "rejected" ? "invalid" : undefined,
            message: status === "rejected" ? "Payment amount must be greater than zero." : undefined,
          },
        };
      },
    };

    const outcome = await new QueueV2Drainer(client).drain();

    expect(seen).toEqual(["a:p1", "b:b", "c:c", "d:p2"]);
    expect(outcome).toMatchObject({ accepted: 1, duplicate: 1, rejected: 1, conflict: 1, sent: 2, paused: false });

    const rows = await sqliteStorage.findAll<SyncQueueItem>("sync_queue");
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
    expect(byId.a.status).toBe("synced");
    expect(byId.b.status).toBe("synced");
    expect(byId.c.status).toBe("failed");
    expect(byId.c.stranded_refused).toBe(true);
    expect(byId.c.last_error).toContain("greater than zero");
    expect(byId.d.conflict_state).toBe("open");
    expect(byId.d.status).toBe("failed");
    expect(byId.d.next_retry_at).toBeUndefined();

    const conflicts = await sqliteStorage.findAll<Record<string, unknown>>("sync_conflicts");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].queue_id).toBe("d");
    expect(JSON.parse(String(conflicts[0].local_fields))).toEqual({ sel_rate: 80 });
    expect(JSON.parse(String(conflicts[0].server_fields))).toEqual({ sel_rate: 95 });
  });

  it("a document does not go out behind a refused master", async () => {
    await save(row({ id: "m", entity_type: "product", entity_id: "p1", store_seq: 1, action: "update", status: "failed", stranded_refused: true }));
    await save(row({ id: "inv", store_seq: 2 }));

    const pushItem = vi.fn();
    const outcome = await new QueueV2Drainer({ pushItem }).drain();

    expect(pushItem).not.toHaveBeenCalled();
    expect(outcome.sent).toBe(0);
    expect(outcome.waiting).toBe(2);
    expect((await sqliteStorage.findById<SyncQueueItem>("sync_queue", "inv"))?.status).toBe("pending");
  });

  it("a barcode clash is parked as a merge offer, not waved through", async () => {
    await save(row({ id: "twin", entity_type: "product", entity_id: "ext-bar-b", store_seq: 1, action: "create" }));

    const client: PushV2Client = {
      pushItem: async (item: PushV2Body) => ({
        success: true,
        verdict: {
          status: "duplicate",
          entity_type: item.entity_type,
          entity_id: item.entity_id,
          merge_offer: true,
          duplicate_of: { id: 7, external_id: "ext-bar-a", barcode: "8901234567890" },
        },
      }),
    };

    const outcome = await new QueueV2Drainer(client).drain();

    expect(outcome).toMatchObject({ duplicate: 0, mergeOffer: 1, sent: 0 });
    const stored = await sqliteStorage.findById<SyncQueueItem>("sync_queue", "twin");
    expect(stored?.status).toBe("failed");
    expect(stored?.conflict_state).toBe("merge_offer");

    const [conflict] = await sqliteStorage.findAll<Record<string, unknown>>("sync_conflicts");
    expect(conflict.state).toBe("merge_offer");
    expect(JSON.parse(String(conflict.server_fields))).toMatchObject({ external_id: "ext-bar-a" });
  });

  it("a network fault records no verdict at all", async () => {
    await save(row({ id: "x", store_seq: 1 }));
    await save(row({ id: "y", store_seq: 2 }));

    const client: PushV2Client = {
      pushItem: async () => {
        throw new Error("503 Service Unavailable");
      },
    };

    const outcome = await new QueueV2Drainer(client).drain();

    expect(outcome.transportError).toContain("503");
    expect(outcome.sent).toBe(0);
    for (const id of ["x", "y"]) {
      const stored = await sqliteStorage.findById<SyncQueueItem>("sync_queue", id);
      expect(stored?.status).toBe("pending");
      expect(stored?.last_error).toBeUndefined();
    }
  });
});