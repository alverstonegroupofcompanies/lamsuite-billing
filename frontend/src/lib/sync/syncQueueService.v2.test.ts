import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { syncQueueService } from "./syncQueueService";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { planDrain, sortDrainOrder, type QueueV2Like } from "./queueV2";

describe("Sync queue v2 (SYNC-107 / T4.6)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    vi.spyOn(syncQueueService, "isOnline").mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enqueues 1,000 writes and drains them in creation order", async () => {
    for (let i = 0; i < 1000; i++) {
      await syncQueueService.enqueue("invoice", `inv_${i}`, "create", { invoice_number: `INV-${i}` });
    }

    const pending = await syncQueueService.getPendingItems();
    expect(pending).toHaveLength(1000);
    expect(pending.map((row) => row.entity_id)).toEqual(
      Array.from({ length: 1000 }, (_, i) => `inv_${i}`)
    );
    expect(pending[0].store_seq).toBe(1);
    expect(pending[999].store_seq).toBe(1000);
    expect(new Set(pending.map((row) => row.queue_id)).size).toBe(1000);
    expect(new Set(pending.map((row) => row.id)).size).toBe(1000);
  });

  it("a second save of the same pending entity keeps its key and place", async () => {
    await syncQueueService.enqueue("invoice", "inv_keep", "create", { grand_total: 10 });
    const first = (await syncQueueService.getPendingItems())[0];

    await syncQueueService.enqueue("invoice", "inv_keep", "update", { grand_total: 20 });
    const after = await syncQueueService.getPendingItems();

    expect(after).toHaveLength(1);
    expect(after[0].id).toBe(first.id);
    expect(after[0].queue_id).toBe(first.queue_id);
    expect(after[0].store_seq).toBe(first.store_seq);
  });

  it("a master carries its base version and changed fields", async () => {
    await syncQueueService.enqueue("product", "prod_1", "update", {
      name: "Renamed",
      version: 4,
      changed_fields: ["name"],
    });

    const row = (await syncQueueService.getPendingItems())[0];
    expect(row.base_version).toBe(4);
    expect(row.changed_fields).toEqual(["name"]);
  });

  it("rows without a store sequence still sort by their saved order", () => {
    const legacy: QueueV2Like[] = [
      { id: "b", entity_type: "invoice", entity_id: "2", status: "pending", created_at: 20 },
      { id: "a", entity_type: "invoice", entity_id: "1", status: "pending", created_at: 10 },
    ];

    expect(sortDrainOrder(legacy).map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("once a master is refused, the documents behind it wait", () => {
    const rows: QueueV2Like[] = [
      { id: "m", queue_id: "m", store_seq: 1, entity_type: "product", entity_id: "p1", status: "failed", stranded_refused: true },
      { id: "d", queue_id: "d", store_seq: 2, entity_type: "invoice", entity_id: "i1", status: "pending" },
      { id: "m2", queue_id: "m2", store_seq: 3, entity_type: "product", entity_id: "p2", status: "pending" },
    ];

    const plan = planDrain(rows);

    expect(plan.drainable).toHaveLength(0);
    expect(plan.waiting.map((entry) => entry.reason)).toEqual([
      "master_refused",
      "waiting_on_rejected_master",
      "waiting_on_rejected_master",
    ]);
    expect(plan.waiting[1].blocked_by).toBe("m");
  });
});