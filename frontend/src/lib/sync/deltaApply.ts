import { sqliteStorage } from "../db/sqliteStorage";
import { getIpcBridge } from "../ipc/ipcBridge";

/**
 * SYNC-102 / R6: a pull response is applied by the native side in one
 * transaction, rows and cursors together. Nothing here writes through the
 * per-record commands, so a crash mid-page cannot leave a cursor ahead of data.
 */
export interface PullRow {
  id: string;
  op: string;
  version?: number | null;
  changed_fields?: string[] | null;
  payload?: Record<string, unknown> | null;
}

export interface PullTypeChanges {
  rows: PullRow[];
  next_cursor: number;
  has_more: boolean;
}

export type PullChanges = Record<string, PullTypeChanges>;

export interface DeltaWrite {
  table: string;
  id: string;
  record: Record<string, unknown>;
  version: number | null;
}

export interface DeltaDelete {
  table: string;
  id: string;
}

export interface DeltaCursor {
  entity_type: string;
  seq: number;
  epoch: number;
}

export interface ApplyDeltaResult {
  written: number;
  deleted: number;
  cursors: number;
  has_more: boolean;
}

const PARTY_TABLES = ["customers", "suppliers", "doctors", "patients"];

const MASTER_TABLES: Record<string, string> = {
  product: "products",
  product_batch: "product_batches",
  salesperson: "salespeople",
  lookup: "master_lookups",
  price_list: "price_lists",
  price_list_item: "price_list_items",
};

/** The till keeps parties apart by role, so the payload's type names the table. */
function partyTable(payload: Record<string, unknown> | null | undefined): string {
  const type = String(payload?.type ?? "customer");
  return PARTY_TABLES.includes(type + "s") ? type + "s" : "customers";
}

export function tablesForType(entityType: string, payload?: Record<string, unknown> | null): string[] {
  if (entityType === "party") {
    return [partyTable(payload)];
  }
  const table = MASTER_TABLES[entityType];
  return table ? [table] : [];
}

const QUEUE_ENTITY_TABLES: Record<string, string[]> = {
  product: ["products"],
  customer: ["customers"],
  party: PARTY_TABLES,
  lookup: ["master_lookups"],
  unit: ["master_lookups"],
  charge_head: ["master_lookups"],
  staff: ["staff_users"],
  staff_user: ["staff_users"],
  settings: ["store_settings"],
  setting: ["store_settings"],
};

/** Queued work the server has not answered for yet, keyed table:id. */
async function buildPendingWriteGuard(): Promise<(table: string, id: string) => boolean> {
  const queued = await sqliteStorage.findAll<any>("sync_queue");
  const held = new Set<string>();
  for (const item of queued) {
    if (!item || item.status === "synced") continue;
    for (const table of QUEUE_ENTITY_TABLES[item.entity_type] || []) {
      held.add(`${table}:${item.entity_id}`);
    }
  }
  return (table, id) => held.has(`${table}:${id}`);
}

/**
 * Applies one type-map of a pull. Returns what was sent so the caller can log a
 * run; throws when the transaction did not commit, so the caller never moves on.
 */
export async function applyDelta(
  storeId: string,
  changes: PullChanges,
  epoch: number,
  options: { isPendingWrite?: (table: string, id: string) => boolean } = {},
): Promise<ApplyDeltaResult> {
  const writes: DeltaWrite[] = [];
  const deletes: DeltaDelete[] = [];
  const cursors: DeltaCursor[] = [];
  let hasMore = false;

  const pending = options.isPendingWrite ?? (await buildPendingWriteGuard());

  for (const [entityType, page] of Object.entries(changes || {})) {
    if (!page) continue;

    for (const row of page.rows || []) {
      const tables = tablesForType(entityType, row.payload);
      if (tables.length === 0) continue;

      if (row.op === "deleted") {
        // A tombstone carries no body, so a party cannot say which role it had.
        // Removing the id from every party table is the only honest delete.
        for (const table of entityType === "party" ? PARTY_TABLES : tables) {
          if (!pending(table, String(row.id))) deletes.push({ table, id: String(row.id) });
        }
        continue;
      }

      const record = { ...(row.payload || {}) };
      if (typeof row.version === "number") {
        record.version = row.version;
      }
      for (const table of tables) {
        // A local edit that has not reached the server is the newer truth here;
        // the push verdict will reconcile it. Overwriting it would lose work.
        if (pending(table, String(row.id))) continue;
        writes.push({
          table,
          id: String(row.id),
          record,
          version: typeof row.version === "number" ? row.version : null,
        });
      }
    }

    if (Number.isFinite(page.next_cursor)) {
      cursors.push({ entity_type: entityType, seq: Number(page.next_cursor), epoch });
    }
    if (page.has_more) hasMore = true;
  }

  const result = await getIpcBridge().invoke<{
    success: boolean;
    written: number;
    deleted: number;
    cursors: number;
  }>("db:apply", {
    store_id: storeId,
    writes,
    deletes,
    cursors,
  });

  return {
    written: Number(result?.written ?? writes.length),
    deleted: Number(result?.deleted ?? deletes.length),
    cursors: Number(result?.cursors ?? cursors.length),
    has_more: hasMore,
  };
}