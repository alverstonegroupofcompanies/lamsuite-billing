import { describe, it, expect, beforeEach, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { QueueV2Drainer } from "./queueV2Drain";
import { SyncConflictStore } from "./syncConflictStore";
import { planDrain } from "./queueV2";
import type { PushV2Client, PushV2Body } from "./pushV2Client";
import type { SyncQueueItem } from "./syncQueueService";

function row(partial: Partial<SyncQueueItem> & { id: string }): SyncQueueItem {
  return {
    entity_type: "product",
    entity_id: partial.id,
    action: "update",
    payload_json: JSON.stringify({ external_id: partial.id, sel_rate: 80 }),
    status: "pending",
    retry_count: 0,
    created_at: Date.now(),
    queue_id: partial.id,
    base_version: 1,
    ...partial,
  } as SyncQueueItem;
}

async function save(item: SyncQueueItem): Promise<void> {
  await sqliteStorage.insertRecord("sync_queue", item.id, item as unknown as Record<string, unknown>);
}

describe("Till conflict store and resolver (SYNC-108 / T5.5)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
  });

  async function conflictScenario() {
    await save(row({ id: "p1" }));
    const client: PushV2Client = {
      pushItem: async (item: PushV2Body) => ({
        success: true,
        verdict: {
          status: "conflict",
          entity_type: item.entity_type,
          entity_id: item.entity_id,
          server_version: 4,
          diff: { sel_rate: { local: 80, server: 95 }, name: { local: "Till", server: "Server" } },
        },
      }),
    };
    await new QueueV2Drainer(client).drain();
  }

  it("a conflicting push waits in the store with both sides shown per field", async () => {
    await conflictScenario();

    const open = await new SyncConflictStore().listOpen();
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      queueId: "p1",
      entityType: "product",
      entityId: "p1",
      serverVersion: 4,
      state: "open",
    });
    expect(open[0].local).toEqual({ sel_rate: 80, name: "Till" });
    expect(open[0].server).toEqual({ sel_rate: 95, name: "Server" });
    expect(open[0].fields).toEqual(["sel_rate", "name"]);
  });

  it("keeping the till's side re-queues it against the shown server version", async () => {
    await conflictScenario();
    const store = new SyncConflictStore();

    await store.resolve("p1", "keep_local");

    const item = await sqliteStorage.findById<SyncQueueItem>("sync_queue", "p1");
    expect(item?.status).toBe("pending");
    expect(item?.base_version).toBe(4);
    expect(item?.conflict_state).toBe("resolved");
    expect((await store.listOpen())).toHaveLength(0);

    const rows = await sqliteStorage.findAll<SyncQueueItem>("sync_queue");
    expect(planDrain(rows).waiting).toHaveLength(0);

    const pushed: PushV2Body[] = [];
    const client: PushV2Client = {
      pushItem: async (body) => {
        pushed.push(body);
        return {
          success: true,
          verdict: { status: "accepted", entity_type: body.entity_type, entity_id: body.entity_id, server_version: 5 },
        };
      },
    };
    await new QueueV2Drainer(client).drain();

    expect(pushed).toHaveLength(1);
    expect(pushed[0].base_version).toBe(4);
    expect((await sqliteStorage.findById<SyncQueueItem>("sync_queue", "p1"))?.status).toBe("synced");
  });

  it("keeping the server's side settles the item without re-sending it", async () => {
    await conflictScenario();
    const store = new SyncConflictStore();

    await store.resolve("p1", "keep_server");

    const item = await sqliteStorage.findById<SyncQueueItem>("sync_queue", "p1");
    expect(item?.status).toBe("synced");
    expect(item?.conflict_state).toBe("resolved");
    expect(await store.listOpen()).toHaveLength(0);

    const pushItem = vi.fn();
    await new QueueV2Drainer({ pushItem }).drain();
    expect(pushItem).not.toHaveBeenCalled();
  });

  it("a push refused for a deleted server row is offered a restore", async () => {
    await save(row({ id: "gone", base_version: 3 }));
    const refusing: PushV2Client = {
      pushItem: async (item: PushV2Body) => ({
        success: true,
        verdict: {
          status: "rejected",
          entity_type: item.entity_type,
          entity_id: item.entity_id,
          reason: "deleted_on_server",
          restore_available: true,
        },
      }),
    };
    await new QueueV2Drainer(refusing).drain();

    const store = new SyncConflictStore();
    const refused = await store.listRefused();
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ queueId: "gone", state: "rejected", restoreOffer: true });

    await store.resolve("gone", "restore");

    const item = await sqliteStorage.findById<SyncQueueItem>("sync_queue", "gone");
    expect(item?.status).toBe("pending");
    expect(item?.action).toBe("create");
    expect(item?.base_version).toBeUndefined();
    expect(item?.stranded_refused).toBe(false);

    const pushed: PushV2Body[] = [];
    await new QueueV2Drainer({
      pushItem: async (body) => {
        pushed.push(body);
        return { success: true, verdict: { status: "accepted", entity_type: body.entity_type, entity_id: body.entity_id } };
      },
    }).drain();
    expect(pushed).toHaveLength(1);
    expect(pushed[0].base_version).toBeUndefined();
    expect(pushed[0].action).toBe("create");
  });

  it("merging a barcode clash moves queued bills onto the server's product", async () => {
    await save(row({
      id: "twin",
      entity_type: "product",
      entity_id: "ext-bar-b",
      action: "create",
      store_seq: 1,
      payload_json: JSON.stringify({ external_id: "ext-bar-b", barcode: "8901234567890" }),
    }));
    await save(row({
      id: "bill",
      entity_type: "invoice",
      entity_id: "bill-1",
      action: "create",
      store_seq: 2,
      payload_json: JSON.stringify({
        external_id: "bill-1",
        items: [{ product_id: "ext-bar-b", qty: 1 }],
      }),
    }));

    await new QueueV2Drainer({
      pushItem: async (item: PushV2Body) => ({
        success: true,
        verdict:
          item.entity_type === "product"
            ? {
                status: "duplicate",
                entity_type: item.entity_type,
                entity_id: item.entity_id,
                merge_offer: true,
                duplicate_of: { id: 7, external_id: "ext-bar-a", barcode: "8901234567890" },
              }
            : {
                status: "accepted",
                entity_type: item.entity_type,
                entity_id: item.entity_id,
              },
      }),
    }).drain();

    await sqliteStorage.insertRecord("products", "ext-bar-b", {
      id: "ext-bar-b",
      external_id: "ext-bar-b",
      name: "Crocin 500mg Tablet",
      barcode: "8901234567890",
    });

    const store = new SyncConflictStore();
    const open = await store.listOpen();
    expect(open).toHaveLength(1);
    expect(open[0].state).toBe("merge_offer");

    await store.resolve("twin", "merge_into_server");

    const bill = await sqliteStorage.findById<SyncQueueItem>("sync_queue", "bill");
    const payload = JSON.parse(String(bill?.payload_json));
    expect(payload.items[0].product_id).toBe("ext-bar-a");
    expect(await sqliteStorage.findById("products", "ext-bar-b")).toBeNull();
    expect((await sqliteStorage.findById<SyncQueueItem>("sync_queue", "twin"))?.status).toBe("synced");
    expect(await store.listOpen()).toHaveLength(0);
  });

  it("restore is refused for a change that was not deleted on the server", async () => {
    await save(row({ id: "bad" }));
    await new QueueV2Drainer({
      pushItem: async (item: PushV2Body) => ({
        success: true,
        verdict: { status: "rejected", entity_type: item.entity_type, entity_id: item.entity_id, reason: "validation_failed" },
      }),
    }).drain();

    await expect(new SyncConflictStore().resolve("bad", "restore")).rejects.toThrow(/nothing to restore/);
  });

  it("resolving an unknown conflict is an error, not a silent drop", async () => {
    await expect(new SyncConflictStore().resolve("nope", "keep_local")).rejects.toThrow(/No queued change/);
  });
});