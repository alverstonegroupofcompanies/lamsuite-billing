import { describe, it, expect, beforeEach } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { buildSyncHealthReport } from "./syncHealthReport";

const NOW = 10_000_000;

describe("Sync health report for the owner (SYNC-112 / T6.6, ONL-004)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
  });

  it("reports the newest cursor and how old it is", async () => {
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

    const report = await buildSyncHealthReport("9", NOW);

    expect(report.pull_seq).toBe(40);
    expect(report.pull_age_seconds).toBe(30);
  });

  it("reports no pull seq for a store it has never received anything for", async () => {
    const report = await buildSyncHealthReport("9", NOW);

    expect(report.pull_seq).toBeNull();
    expect(report.pull_age_seconds).toBeNull();
  });

  it("has nothing to report about sending, because this till sends nothing", async () => {
    const report = await buildSyncHealthReport("9", NOW);

    expect(report.push_age_seconds).toBeNull();
    expect(report.pending).toBe(0);
    expect(report.failures).toBe(0);
    expect(report.conflicts).toBe(0);
  });
});
