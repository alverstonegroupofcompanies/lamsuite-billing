import { syncCursorStore } from "./syncCursorStore";

/**
 * SYNC-112 / T6.6: what a counter tells the owner about its own sync on the
 * heartbeat. Ages are computed here, from this machine's clock, and reported as
 * durations — a till with the wrong wall clock still reports an honest age.
 *
 * ONL-004 / T5.0: the till queues nothing, so there is no push age and nothing
 * pending, failed or waiting on a decision to report. The fields stay in the
 * heartbeat so an owner's older counters keep filling the same columns.
 */
export interface SyncHealthReport {
  pull_seq: number | null;
  pull_age_seconds: number | null;
  push_age_seconds: null;
  pending: number;
  failures: number;
  conflicts: number;
}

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

  return {
    pull_seq: maxSeq,
    pull_age_seconds: newestPull === null ? null : Math.max(0, Math.round((now - newestPull) / 1000)),
    push_age_seconds: null,
    pending: 0,
    failures: 0,
    conflicts: 0,
  };
}