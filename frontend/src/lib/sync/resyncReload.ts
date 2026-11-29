import { applyDelta, type PullChanges, type ApplyDeltaResult } from "./deltaApply";

/**
 * SYN-005 / T7.3: one type's snapshot is pulled page by page into memory and
 * handed to the native swap in a single apply. The cursor only advances when
 * that apply commits, so an interrupted reload retries from zero and the old
 * catalogue stays whole until the swap.
 */

export interface SnapshotRow {
  id: string;
  op: string;
  version?: number | null;
  changed_fields?: string[] | null;
  payload?: Record<string, unknown> | null;
}

export interface SnapshotPage {
  rows: SnapshotRow[];
  next_cursor: number;
  has_more: boolean;
}

export interface ReloadDeps {
  storeId: string;
  type: string;
  /** A getter lets the epoch the server returned with a page reach the swap. */
  epoch?: number | (() => number);
  fetchPage: (cursor: number) => Promise<SnapshotPage>;
  apply?: (changes: PullChanges, epoch: number) => Promise<Pick<ApplyDeltaResult, "written">>;
  maxPages?: number;
}

export interface ReloadResult {
  pages: number;
  written: number;
  cursor: number;
}

const DEFAULT_MAX_PAGES = 200;

export async function reloadTypeSnapshot(deps: ReloadDeps): Promise<ReloadResult> {
  const { storeId, type, fetchPage } = deps;
  const resolveEpoch = () => (typeof deps.epoch === "function" ? deps.epoch() : deps.epoch ?? 1);
  const apply = deps.apply ?? ((changes, ep) => applyDelta(storeId, changes, ep));
  const maxPages = deps.maxPages ?? DEFAULT_MAX_PAGES;

  const rows: SnapshotRow[] = [];
  let cursor = 0;
  let pages = 0;

  for (;;) {
    const page = await fetchPage(cursor);
    pages += 1;
    rows.push(...(page.rows || []));
    if (!page.has_more) {
      cursor = page.next_cursor;
      break;
    }
    cursor = page.next_cursor;
    if (pages >= maxPages) {
      throw new Error(`Snapshot for ${type} is larger than ${maxPages} pages; refusing to apply a partial type.`);
    }
  }

  const result = await apply(
    { [type]: { rows, next_cursor: cursor, has_more: false } },
    resolveEpoch(),
  );

  return { pages, written: Number(result?.written ?? rows.length), cursor };
}