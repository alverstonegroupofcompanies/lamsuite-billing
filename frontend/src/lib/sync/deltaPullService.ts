import { applyDelta, type PullChanges } from "./deltaApply";
import { syncCursorStore } from "./syncCursorStore";

/**
 * SYNC-105 / T3.4: drives the v2 pull to exhaustion one page at a time. Each
 * page is applied atomically and its cursor saved before the next request, so a
 * crash loses at most the page in flight.
 */
export interface PullResponse {
  epoch: number;
  changes: PullChanges;
  resync_required?: Array<{ type: string; reason: string }>;
}

export interface PullClient {
  /** `epoch` is the one the cursors were written under; the server rejects a stale lineage. */
  pull(storeId: string, cursors: Record<string, number>, types?: string[], epoch?: number): Promise<PullResponse>;
}

export interface PullAndApplyResult {
  pages: number;
  applied: number;
  resync: Array<{ type: string; reason: string }>;
}

export async function pullAndApply(
  storeId: string,
  client: PullClient,
  types?: string[],
): Promise<PullAndApplyResult> {
  let pages = 0;
  let applied = 0;
  const resync: Array<{ type: string; reason: string }> = [];
  const reported = new Set<string>();
  let retriedAfterResync = false;
  let epoch = 1;

  for (;;) {
    const stored = await syncCursorStore.all(storeId);
    const cursors: Record<string, number> = {};
    let cursorEpoch: number | undefined;
    for (const [type, cursor] of Object.entries(stored)) {
      cursors[type] = cursor.seq;
      if (cursorEpoch === undefined) cursorEpoch = cursor.epoch;
    }

    const response = await client.pull(storeId, cursors, types, cursorEpoch);
    epoch = Number(response.epoch) || epoch;
    pages++;

    if (response.resync_required?.length) {
      // A cursor the server cannot serve is worthless; dropping it makes the
      // next call a first pull for that type instead of silently skipping rows.
      let retry = false;
      for (const item of response.resync_required) {
        if (!reported.has(item.type)) {
          reported.add(item.type);
          resync.push(item);
        }
        const heldCursor = item.type in cursors;
        await syncCursorStore.clearType(storeId, item.type);
        if (heldCursor && (item.reason === "epoch_mismatch" || item.reason === "cursor_below_compaction")) {
          retry = true;
        }
      }

      // A restore or compaction invalidated cursors we held: pull again from
      // zero now, so the till recovers in this run instead of the next one.
      if (retry && !retriedAfterResync) {
        retriedAfterResync = true;
        continue;
      }

      return { pages, applied, resync };
    }

    const result = await applyDelta(storeId, response.changes, epoch);
    applied += result.written;

    if (!result.has_more) {
      return { pages, applied, resync };
    }
  }
}