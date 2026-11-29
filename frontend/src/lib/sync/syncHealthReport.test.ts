import { describe, it, expect, beforeEach } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { syncStatusStore } from "./syncStatusStore";
import { buildSyncHealthReport } from "./syncHealthReport";

const NOW = 10_000_000;

describe("Sync health report for the owner (SYNC-112 / T6.6)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
  });

  it("reports the newest cursor, its age, and the queue's backlog", async () => {
    await sqliteStorage.insertRecord("sync_cursors", "9:product", {
      store_id: "9",
      entity_type: "product",
      seq: 40,
      epoch: 1,
      updated_at: NOW - 30_000,
    });
    await sqliteStorage.insertRecord("sync_cursors", "9:party", {
      store_id: "9",
      entity_type: "party",
      seq: 12,
      epoch: 1,
      updated_at: NOW - 90_000,
    });

    const row = (id: string, status: string, conflict?: string) => ({
      entity_type: "invoice",
      entity_id: id,
      action: "create",
      payload_json: "{}",
      status,
      retry_count: 0,
      created_at: 1,
      ...(conflict ? { conflict_state: conflict } : {}),
    });
    await sqliteStorage.insertRecord("sync_queue", "a", row("a", "pending"));
    await sqliteStorage.insertRecord("sync_queue", "b", row("b", "failed", "rejected"));
    await sqliteStorage.insertRecord("sync_queue", "c", row("c", "failed", "open"));
    await sqliteStorage.insertRecord("sync_queue", "d", row("d", "synced"));

    syncStatusStore.pulled(["product"], NOW - 5_000);

    const report = await buildSyncHealthReport("9", NOW);

    expect(report.pull_seq).toBe(40);
    expect(report.pull_age_seconds).toBe(30);
    expect(report.push_age_seconds).toBe(5);
    expect(report.pending).toBe(3);
    expect(report.failures).toBe(2);
    expect(report.conflicts).toBe(2);
  });

  it("reports no pull seq for a store it has never received anything for", async () => {
    const report = await buildSyncHealthReport("9", NOW);

    expect(report.pull_seq).toBeNull();
    expect(report.pull_age_seconds).toBeNull();
    expect(report.pending).toBe(0);
  });

  it("does not claim a push age from a run that failed", async () => {
    syncStatusStore.pulled(["product"], NOW - 1_000);
    syncStatusStore.failed("push", "timeout", NOW - 500);

    const report = await buildSyncHealthReport("9", NOW);

    expect(report.push_age_seconds).toBeNull();
  });
});