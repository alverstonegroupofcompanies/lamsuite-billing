import { describe, it, expect, beforeEach } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { QueueV2Drainer } from "./queueV2Drain";
import { DeviceAuthError } from "../auth/deviceAuthFailure";
import type { PushV2Client } from "./pushV2Client";
import type { SyncQueueItem } from "./syncQueueService";

async function save(id: string, storeSeq: number): Promise<void> {
  const item: SyncQueueItem = {
    id,
    entity_type: "invoice",
    entity_id: id,
    action: "create",
    payload_json: "{}",
    status: "pending",
    retry_count: 0,
    created_at: Date.now() + storeSeq,
    queue_id: id,
    store_seq: storeSeq,
  };
  await sqliteStorage.insertRecord("sync_queue", id, item as unknown as Record<string, unknown>);
}

describe("Queue v2 credential refusal and transport (SYNC-107 / T4.8)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
  });

  it("a refused device credential pauses the drain without writing verdicts", async () => {
    await save("a", 1);
    await save("b", 2);

    const client: PushV2Client = {
      pushItem: async () => {
        throw new DeviceAuthError(401, "DEVICE_RETIRED", "This device has been retired.");
      },
    };

    const outcome = await new QueueV2Drainer(client).drain();

    expect(outcome.paused).toBe(true);
    expect(outcome.sent).toBe(0);
    expect(outcome.transportError).toBeUndefined();

    for (const id of ["a", "b"]) {
      const stored = await sqliteStorage.findById<SyncQueueItem>("sync_queue", id);
      expect(stored?.status).toBe("pending");
      expect(stored?.stranded_refused).toBeUndefined();
      expect(stored?.last_error).toBeUndefined();
    }
  });

  it("an accepted item before a transport fault stays synced; the rest stay pending", async () => {
    await save("a", 1);
    await save("b", 2);

    let calls = 0;
    const client: PushV2Client = {
      pushItem: async (item) => {
        calls++;
        if (calls === 2) throw new Error("connection reset");
        return { success: true, verdict: { status: "accepted", entity_type: item.entity_type, entity_id: item.entity_id, server_version: 1 } };
      },
    };

    const outcome = await new QueueV2Drainer(client).drain();

    expect(outcome.transportError).toContain("connection reset");
    expect((await sqliteStorage.findById<SyncQueueItem>("sync_queue", "a"))?.status).toBe("synced");
    expect((await sqliteStorage.findById<SyncQueueItem>("sync_queue", "b"))?.status).toBe("pending");
  });
});