import type { EntityDefinition, ImportExecutionResult, RowAction } from "../registry/types";
import { fetchServerImportHistory } from "../../data/serverDataExchange";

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
  async rollbackImport(_batchId: string): Promise<{ success: boolean; revertedCount: number }> {
    throw new Error(BULK_IMPORT_REFUSAL);
  }

  /**
   * Retrieve import history list from the store server.
   */
  async getImportHistory(): Promise<any[]> {
    const history = await fetchServerImportHistory();
    return history.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  }
}

export const transactionalImporter = new TransactionalImporter();
