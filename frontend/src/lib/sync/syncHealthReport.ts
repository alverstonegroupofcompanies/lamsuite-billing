import { sqliteStorage } from "../db/sqliteStorage";
import { syncCursorStore } from "./syncCursorStore";
import { syncStatusStore } from "./syncStatusStore";

/**
 * SYNC-112 / T6.6: what a counter tells the owner about its own sync on the
 * heartbeat. Ages are computed here, from this machine's clock, and reported as
 * durations — a till with the wrong wall clock still reports an honest age.
 */
export interface SyncHealthReport {
  pull_seq: number | null;
  pull_age_seconds: number | null;
  push_age_seconds: number | null;
  pending: number;
  failures: number;
  conflicts: number;
}

interface QueueRow {
  status?: string;
  conflict_state?: string;
}

const NEEDS_DECISION = new Set(["open", "merge_offer", "rejected"]);

export async function buildSyncHealthReport(
  storeId: string,
  now: number = Date.now()
): Promise<SyncHealthReport> {
  const cursors = storeId ? await syncCursorStore.all(storeId) : {};

  let maxSeq: number | null = null;
  let newestPull: number | null = null;
  for (const cursor of Object.values(cursors)) {
    maxSeq = maxSeq === null ? cursor.seq : Math.max(maxSeq, cursor.seq);
    newestPull = newestPull === null ? cursor.updated_at : Math.max(newestPull, cursor.updated_at);
  }

  const rows = await sqliteStorage.findAll<QueueRow>("sync_queue");
  const snapshot = syncStatusStore.snapshot(now);

  return {
    pull_seq: maxSeq,
    pull_age_seconds: newestPull === null ? null : Math.max(0, Math.round((now - newestPull) / 1000)),
    // A run that ended in failure is not evidence the server last took a push.
    push_age_seconds:
      snapshot.lastRunAt === null || snapshot.lastError !== null
        ? null
        : Math.max(0, Math.round((now - snapshot.lastRunAt) / 1000)),
    pending: rows.filter((row) => row.status !== "synced").length,
    failures: rows.filter((row) => row.status === "failed").length,
    conflicts: rows.filter((row) => NEEDS_DECISION.has(String(row.conflict_state ?? ""))).length,
  };
}