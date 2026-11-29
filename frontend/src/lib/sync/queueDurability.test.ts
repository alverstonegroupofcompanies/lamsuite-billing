import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { syncQueueService, type SyncQueueItem } from "./syncQueueService";

async function save(partial: Partial<SyncQueueItem> & { id: string }): Promise<void> {
  const item: SyncQueueItem = {
    entity_type: "invoice",
    entity_id: partial.id,
    action: "create",
    payload_json: JSON.stringify({ external_id: partial.id, grand_total: 100 }),
    status: "pending",
    retry_count: 0,
    created_at: Date.now(),
    queue_id: `q-${partial.id}`,
    ...partial,
  } as SyncQueueItem;
  await sqliteStorage.insertRecord("sync_queue", partial.id, item as unknown as Record<string, unknown>);
}

describe("Queue durability across a kill (SYNC-107 / T4.7)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    vi.spyOn(syncQueueService, "isOnline").mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("restores a row a kill left in flight, with its payload and place", async () => {
    await save({ id: "done", store_seq: 1, status: "synced" });
    await save({ id: "stuck", store_seq: 2, status: "in_progress" });
    await save({ id: "next", store_seq: 3 });

    const recovered = await syncQueueService.recoverAfterRestart();

    expect(recovered).toEqual(["stuck"]);
    const stuck = await sqliteStorage.findById<SyncQueueItem>("sync_queue", "stuck");
    expect(stuck?.status).toBe("pending");
    expect(stuck?.store_seq).toBe(2);
    expect(stuck?.queue_id).toBe("q-stuck");
    expect(JSON.parse(stuck!.payload_json)).toEqual({ external_id: "stuck", grand_total: 100 });
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(3);
  });

  it("keeps the write-ahead marker and does not duplicate the write after restart", async () => {
    await sqliteStorage.insertRecord("offline_durable_queue", "inv_durable", {
      id: "inv_durable",
      entity_type: "invoice",
      status: "queued",
    });
    await save({ id: "queue_row", entity_id: "inv_durable", store_seq: 1 });

    await syncQueueService.recoverAfterRestart();
    await syncQueueService.enqueue("invoice", "inv_durable", "create", { grand_total: 120 });

    const queue = await sqliteStorage.findAll<SyncQueueItem>("sync_queue");
    expect(queue).toHaveLength(1);
    expect(queue[0].queue_id).toBe("q-queue_row");

    const markers = await sqliteStorage.findAll("offline_durable_queue");
    expect(markers).toHaveLength(1);
    expect((markers[0] as Record<string, unknown>).status).toBe("queued");
  });

  it("a synced row is never resurrected by recovery", async () => {
    await save({ id: "finished", store_seq: 1, status: "synced" });

    expect(await syncQueueService.recoverAfterRestart()).toEqual([]);
    expect((await sqliteStorage.findById<SyncQueueItem>("sync_queue", "finished"))?.status).toBe("synced");
  });
});