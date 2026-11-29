import { sqliteStorage } from "../db/sqliteStorage";
import type { SyncQueueItem } from "./syncQueueService";
import { sortDrainOrder } from "./queueV2";

type StorageLike = Pick<typeof sqliteStorage, "findAll" | "findById" | "insertRecord" | "deleteRecord">;

export type ConflictChoice = "keep_local" | "keep_server" | "restore" | "merge_into_server";

export interface SyncConflictView {
  queueId: string;
  entityType: string;
  entityId: string;
  serverVersion: number | null;
  local: Record<string, unknown>;
  server: Record<string, unknown>;
  fields: string[];
  state: "open" | "rejected" | "merge_offer";
  createdAt: number;
  /** The server row was deleted; the till may put its copy back deliberately. */
  restoreOffer: boolean;
  /** The surviving product a barcode clash should merge into. */
  duplicateOf?: Record<string, unknown>;
}

/**
 * SYNC-108 / T5.5: the till side of a conflict. A conflicting push waits here
 * until a person chooses a side; a push refused because the server row is gone
 * waits with a restore offer. Resolving never guesses — it records the choice
 * and puts the item back in the queue in a way the drain can carry.
 */
export class SyncConflictStore {
  constructor(private storage: StorageLike = sqliteStorage) {}

  async listOpen(): Promise<SyncConflictView[]> {
    const rows = await this.storage.findAll<Record<string, unknown>>("sync_conflicts");
    return rows
      .filter((raw) => raw.state === "open" || raw.state === "merge_offer")
      .map((raw) => this.viewOf(raw))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  async listRefused(): Promise<SyncConflictView[]> {
    const rows = await this.storage.findAll<SyncQueueItem>("sync_queue");
    const refused: SyncConflictView[] = [];

    for (const row of sortDrainOrder(rows)) {
      if (row.status !== "failed" || row.conflict_state !== "rejected") continue;
      const response = (row.server_response ?? {}) as Record<string, unknown>;
      refused.push({
        queueId: row.queue_id ?? row.id,
        entityType: row.entity_type,
        entityId: row.entity_id,
        serverVersion: typeof response.server_version === "number" ? response.server_version : null,
        local: {},
        server: {},
        fields: [],
        state: "rejected",
        createdAt: Number(row.created_at) || 0,
        restoreOffer: response.reason === "deleted_on_server",
      });
    }

    return refused;
  }

  async resolve(queueId: string, choice: ConflictChoice): Promise<void> {
    const conflict = await this.findConflict(queueId);
    const item = await this.findQueueRow(queueId);

    if (!item) {
      throw new Error(`No queued change for conflict ${queueId}.`);
    }

    switch (choice) {
      case "keep_local":
        // The till's values go out against the revision the server showed in
        // the diff, so they land instead of colliding again.
        item.status = "pending";
        if (conflict?.server_version != null) {
          item.base_version = Number(conflict.server_version);
        }
        item.conflict_state = "resolved";
        item.stranded_refused = false;
        item.next_retry_at = undefined;
        item.last_error = undefined;
        break;

      case "keep_server":
        item.status = "synced";
        item.conflict_state = "resolved";
        item.stranded_refused = false;
        item.next_retry_at = undefined;
        item.last_error = `Kept the store server's values for ${item.entity_type}.`;
        break;

      case "restore":
        if (!this.isRestoreOffer(conflict, item)) {
          throw new Error("This change was not refused for a deleted record; there is nothing to restore.");
        }
        item.status = "pending";
        item.action = "create";
        item.base_version = undefined;
        item.conflict_state = "resolved";
        item.stranded_refused = false;
        item.next_retry_at = undefined;
        item.last_error = undefined;
        break;

      case "merge_into_server": {
        const surviving = this.parseSide(conflict?.server_fields);
        if (!conflict || conflict.state !== "merge_offer" || Object.keys(surviving).length === 0) {
          throw new Error("This change is not a barcode clash; there is nothing to merge.");
        }
        const target = String(surviving.external_id ?? surviving.id ?? "");
        if (target === "") {
          throw new Error("The server did not name the product to merge into.");
        }

        const localId = await this.localProductId(item);
        await this.repointQueuedProduct(localId, target);
        await this.removeLocalProduct(localId);

        item.status = "synced";
        item.conflict_state = "resolved";
        item.stranded_refused = false;
        item.next_retry_at = undefined;
        item.last_error = undefined;
        break;
      }

      default:
        throw new Error(`Unknown conflict choice: ${String(choice)}`);
    }

    await this.storage.insertRecord("sync_queue", item.id, item as unknown as Record<string, unknown>);

    if (conflict) {
      await this.storage.insertRecord("sync_conflicts", queueId, {
        ...conflict,
        state: "resolved",
        resolution: choice,
        resolved_at: Date.now(),
      });
    }
  }

  private async findConflict(queueId: string): Promise<Record<string, unknown> | null> {
    const rows = await this.storage.findAll<Record<string, unknown>>("sync_conflicts");
    return rows.find((row) => row.queue_id === queueId) ?? null;
  }

  private async localProductId(item: SyncQueueItem): Promise<string> {
    const payload = this.parseSide(item.payload_json as unknown as string);
    return String(payload.external_id ?? payload.id ?? item.entity_id);
  }

  /** A bill waiting to go out must name the product the server kept. */
  private async repointQueuedProduct(localId: string, target: string): Promise<void> {
    const rows = await this.storage.findAll<SyncQueueItem>("sync_queue");
    for (const row of rows) {
      if (row.status === "synced") continue;
      const payload = this.parseSide(row.payload_json as unknown as string);
      if (this.replaceProductRefs(payload, localId, target)) {
        row.payload_json = JSON.stringify(payload);
        await this.storage.insertRecord("sync_queue", row.id, row as unknown as Record<string, unknown>);
      }
    }
  }

  private replaceProductRefs(node: unknown, localId: string, target: string): boolean {
    let changed = false;

    if (Array.isArray(node)) {
      for (const entry of node) {
        changed = this.replaceProductRefs(entry, localId, target) || changed;
      }
      return changed;
    }

    if (node === null || typeof node !== "object") {
      return false;
    }

    const record = node as Record<string, unknown>;
    for (const [key, value] of Object.entries(record)) {
      if ((key === "product_id" || key === "productId") && String(value) === localId) {
        record[key] = target;
        changed = true;
        continue;
      }
      changed = this.replaceProductRefs(value, localId, target) || changed;
    }

    return changed;
  }

  private async removeLocalProduct(localId: string): Promise<void> {
    const products = await this.storage.findAll<Record<string, unknown>>("products");
    for (const product of products) {
      if (String(product.id) === localId || String(product.external_id ?? "") === localId) {
        await this.storage.deleteRecord("products", String(product.id));
      }
    }

    const batches = await this.storage.findAll<Record<string, unknown>>("product_batches");
    for (const batch of batches) {
      if (String(batch.product_id) === localId) {
        await this.storage.deleteRecord("product_batches", String(batch.id));
      }
    }
  }

  private async findQueueRow(queueId: string): Promise<SyncQueueItem | null> {
    const byKey = await this.storage.findById<SyncQueueItem>("sync_queue", queueId);
    if (byKey) return byKey;

    const rows = await this.storage.findAll<SyncQueueItem>("sync_queue");
    return rows.find((row) => row.queue_id === queueId) ?? null;
  }

  private isRestoreOffer(conflict: Record<string, unknown> | null, item: SyncQueueItem): boolean {
    const response = (item.server_response ?? {}) as Record<string, unknown>;
    return response.reason === "deleted_on_server" || conflict?.state === "deleted_on_server";
  }

  private viewOf(raw: Record<string, unknown>): SyncConflictView {
    const local = this.parseSide(raw.local_fields);
    const server = this.parseSide(raw.server_fields);

    return {
      queueId: String(raw.queue_id),
      entityType: String(raw.entity_type),
      entityId: String(raw.entity_id),
      serverVersion: raw.server_version == null ? null : Number(raw.server_version),
      local,
      server,
      fields: Array.from(new Set([...Object.keys(local), ...Object.keys(server)])),
      state: raw.state === "merge_offer" ? "merge_offer" : "open",
      createdAt: Number(raw.created_at) || 0,
      restoreOffer: raw.state === "deleted_on_server",
      ...(raw.state === "merge_offer" ? { duplicateOf: server } : {}),
    };
  }

  private parseSide(value: unknown): Record<string, unknown> {
    if (typeof value !== "string") {
      return {};
    }
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
}

export const syncConflictStore = new SyncConflictStore();