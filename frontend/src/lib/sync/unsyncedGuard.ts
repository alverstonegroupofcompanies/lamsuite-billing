import { sqliteStorage } from "../db/sqliteStorage";

const UNSYNCED_DOC_TABLES = [
  "invoices",
  "purchase_documents",
  "purchase_returns",
  "sales_returns",
] as const;

const ENTITY_TABLE_ALIAS: Record<string, string> = {
  invoice: "invoices",
  purchase: "purchase_documents",
  purchase_bill: "purchase_documents",
  purchase_return: "purchase_returns",
  sales_return: "sales_returns",
};

function canonicalKey(entityType: string | undefined, entityId: unknown, fallback: string): string {
  if (!entityId) return fallback;
  const rawType = String(entityType || "doc").toLowerCase();
  const normalized = ENTITY_TABLE_ALIAS[rawType] ?? rawType;
  return `${normalized}:${String(entityId)}`;
}

/**
 * Counts distinct offline transactions that have not yet been acknowledged by the server.
 * Checks both legacy `sync_queue` and `sync_queue_v2`, plus pending/failed rows in local
 * document tables so an offline bill or purchase is never missed.
 */
export async function countUnsyncedOfflineRecords(): Promise<number> {
  const unsyncedKeys = new Set<string>();

  try {
    const queue = await sqliteStorage.findAll<any>("sync_queue").catch(() => []);
    for (const item of queue || []) {
      if (item && item.status !== "synced") {
        unsyncedKeys.add(canonicalKey(item.entity_type, item.entity_id, `q1:${item.id}`));
      }
    }
  } catch {
    // Table may not exist in minimal test setups.
  }

  try {
    const queueV2 = await sqliteStorage.findAll<any>("sync_queue_v2").catch(() => []);
    for (const item of queueV2 || []) {
      if (item && item.status !== "acked" && item.status !== "synced") {
        unsyncedKeys.add(canonicalKey(item.entity_type, item.entity_id, `q2:${item.id}`));
      }
    }
  } catch {
    // Table may not exist in minimal test setups.
  }

  for (const table of UNSYNCED_DOC_TABLES) {
    try {
      const rows = await sqliteStorage.findAll<any>(table).catch(() => []);
      for (const row of rows || []) {
        if (row && row.sync_state && row.sync_state !== "synced") {
          unsyncedKeys.add(`${table}:${row.id}`);
        }
      }
    } catch {
      // Ignore missing table.
    }
  }

  return unsyncedKeys.size;
}
