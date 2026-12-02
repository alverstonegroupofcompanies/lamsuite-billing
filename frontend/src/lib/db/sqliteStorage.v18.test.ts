import { describe, it, expect } from "vitest";
import { MIGRATIONS, sqliteStorage, getMockDatabase } from "./sqliteStorage";

/**
 * SYNC-104 / T3.1: schema v18 carries the cursor, version and conflict state the
 * delta pipeline needs, and upgrades the queue rows already on disk.
 */
describe("till schema v18", () => {
  const v18 = MIGRATIONS.find((m) => m.version === 18);

  it("advances the declared schema past the delta-sync baseline", async () => {
    expect(v18, "migration 18 is missing").toBeDefined();
    expect(v18!.version).toBe(18);
    expect(new Set(MIGRATIONS.map((m) => m.version)).size).toBe(MIGRATIONS.length);

    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    expect(await sqliteStorage.getDatabaseVersion()).toBe(MIGRATIONS[MIGRATIONS.length - 1].version);
  });

  it("gives kv_store the store, version and timestamp columns with indexes", () => {
    for (const column of ["store_id", "sync_version", "updated_ms"]) {
      expect(v18!.sql).toContain(`ALTER TABLE kv_store ADD COLUMN ${column}`);
    }
    expect(v18!.sql).toContain("CREATE INDEX IF NOT EXISTS idx_kv_store ON kv_store(store_id, table_name)");
    expect(v18!.sql).toContain("CREATE INDEX IF NOT EXISTS idx_kv_version ON kv_store(store_id, table_name, sync_version)");
  });

  it("declares cursors, versions, conflicts and runs", () => {
    for (const table of ["sync_cursors", "sync_versions", "sync_conflicts", "sync_runs"]) {
      expect(v18!.sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
    expect(v18!.sql).toContain("PRIMARY KEY (store_id, entity_type)");
    expect(v18!.sql).toContain("PRIMARY KEY (store_id, entity_type, entity_id)");
  });

  it("adds the queue columns v2 drains in order and records verdicts", () => {
    for (const column of [
      "queue_id", "store_seq", "base_version", "changed_fields",
      "next_retry_at", "stranded_refused", "conflict_state", "server_response",
    ]) {
      expect(v18!.sql).toContain(`ALTER TABLE sync_queue ADD COLUMN ${column}`);
    }
  });

  it("backfills queue ids and per-store sequences on existing rows", () => {
    expect(v18!.sql).toMatch(/UPDATE sync_queue\s+SET queue_id/);
    expect(v18!.sql).toMatch(/ROW_NUMBER\(\) OVER \(PARTITION BY store_id\s+ORDER BY created_at, id\)/);
    expect(v18!.sql).toContain("WHERE queue_id IS NULL");
    expect(v18!.sql).toContain("WHERE store_seq IS NULL");
  });

  it("declares the durable queue table the online-first service already writes", () => {
    expect(v18!.sql).toContain("CREATE TABLE IF NOT EXISTS offline_durable_queue");
    for (const column of ["id", "store_id", "entity_type", "document_number", "payload_json", "status", "created_at"]) {
      expect(v18!.sql).toContain(column);
    }
  });
});