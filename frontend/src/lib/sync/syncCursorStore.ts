import { sqliteStorage } from "../db/sqliteStorage";

/**
 * SYNC-103 / R3: the only authority on what a till has received. Keyed by store
 * and type, cleared on a store switch or a resync — never reused across stores.
 */
export interface SyncCursor {
  store_id: string;
  entity_type: string;
  seq: number;
  epoch: number;
  updated_at: number;
}

const TABLE = "sync_cursors";

const keyFor = (storeId: string, entityType: string) => `${storeId}:${entityType}`;

export const syncCursorStore = {
  async get(storeId: string, entityType: string): Promise<SyncCursor | null> {
    if (!storeId) return null;
    const row = await sqliteStorage.findById<SyncCursor>(TABLE, keyFor(storeId, entityType));
    return row && row.store_id === storeId ? row : null;
  },

  async all(storeId: string): Promise<Record<string, SyncCursor>> {
    if (!storeId) return {};
    const rows = await sqliteStorage.findAll<SyncCursor>(TABLE);
    const out: Record<string, SyncCursor> = {};
    for (const row of rows) {
      if (row && row.store_id === storeId) {
        out[row.entity_type] = row;
      }
    }
    return out;
  },

  async set(storeId: string, entityType: string, seq: number, epoch: number): Promise<void> {
    if (!storeId || !entityType) return;
    await sqliteStorage.insertRecord(TABLE, keyFor(storeId, entityType), {
      store_id: storeId,
      entity_type: entityType,
      seq: Math.max(0, Math.trunc(seq) || 0),
      epoch: Math.max(1, Math.trunc(epoch) || 1),
      updated_at: Date.now(),
    });
  },

  async clear(storeId: string): Promise<void> {
    if (!storeId) return;
    const rows = await sqliteStorage.findAll<SyncCursor>(TABLE);
    for (const row of rows) {
      if (row && row.store_id === storeId) {
        await sqliteStorage.deleteRecord(TABLE, keyFor(storeId, row.entity_type));
      }
    }
  },

  /** One type asks for a snapshot: forget its cursor, leave the rest alone. */
  async clearType(storeId: string, entityType: string): Promise<void> {
    if (!storeId || !entityType) return;
    await sqliteStorage.deleteRecord(TABLE, keyFor(storeId, entityType));
  },
};