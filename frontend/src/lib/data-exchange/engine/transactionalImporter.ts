import type { EntityDefinition, ImportExecutionResult, RowAction } from "../registry/types";
import { sqliteStorage } from "../../db/sqliteStorage";

export interface ImportOptions {
  entityDef: EntityDefinition;
  fileName: string;
  rows: Record<string, any>[];
  rowActions?: Map<number, RowAction>; // per-row action overrides from editable grid
  actionPolicy?: "create_missing_masters" | "skip_duplicates" | "update_existing" | "merge_existing";
  userId?: string;
  userName?: string;
  storeId?: string;
  counterId?: string;
  onProgress?: (progress: { current: number; total: number; percent: number }) => void;
  shouldCancel?: () => boolean;
}

export interface UndoRecord {
  table: string;
  id: string;
  action: "inserted" | "updated";
  previousData: Record<string, any> | null;
}

export const BULK_IMPORT_REFUSAL =
  "Bulk import runs on the store server, not on this till. Import the file from the admin panel's Masters screen so every row is filed and validated in the book itself.";

export class TransactionalImporter {
  /**
   * ONL-001: a record exists because the server filed it. The till keeps the parser, the column
   * mapper and the dry run — the reading and the warnings — and stops there: importing here would
   * put rows on one counter's cache that the store's book has never heard of.
   */
  async executeImport(_options: ImportOptions): Promise<ImportExecutionResult> {
    throw new Error(BULK_IMPORT_REFUSAL);
  }

  /**
   * Reversible Rollback: undo a batch an older build imported before the till stopped filing
   * records of its own. A row this till never wrote is not this till's to delete.
   */
  async rollbackImport(batchId: string): Promise<{ success: boolean; revertedCount: number }> {
    const history = await sqliteStorage.findById<any>("import_history", batchId);
    if (!history) {
      throw new Error(`Import batch history not found: ${batchId}`);
    }

    if (history.status === "rolled_back") {
      throw new Error(`Import batch ${batchId} has already been rolled back.`);
    }

    const undoRecords: UndoRecord[] = history.undo_snapshot_json
      ? JSON.parse(history.undo_snapshot_json)
      : [];

    let revertedCount = 0;
    for (const record of undoRecords) {
      if (record.action === "inserted") {
        // Delete newly created record
        await sqliteStorage.deleteRecord(record.table, record.id);
        revertedCount++;
      } else if (record.action === "updated" && record.previousData) {
        // Restore previous record content
        await sqliteStorage.updateRecord(record.table, record.id, record.previousData);
        revertedCount++;
      }
    }

    // Mark status as rolled back
    await sqliteStorage.updateRecord("import_history", batchId, {
      status: "rolled_back",
    });

    // Record audit log
    const auditId = `aud_rb_${Date.now()}`;
    await sqliteStorage.insertRecord("security_audit_logs", auditId, {
      id: auditId,
      event_type: "data_import_rollback",
      user_id: "usr_admin",
      user_name: "Store Admin",
      counter_id: "counter_01",
      details: JSON.stringify({ batchId, revertedCount }),
      ip_address: "127.0.0.1",
      created_at: Date.now(),
    });

    return { success: true, revertedCount };
  }

  /**
   * Retrieve import history list.
   */
  async getImportHistory(): Promise<any[]> {
    const history = await sqliteStorage.findAll<any>("import_history");
    return history.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  }
}

export const transactionalImporter = new TransactionalImporter();
