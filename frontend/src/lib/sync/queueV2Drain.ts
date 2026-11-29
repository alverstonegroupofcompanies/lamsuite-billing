import { sqliteStorage } from "../db/sqliteStorage";
import { DeviceAuthError } from "../auth/deviceAuthFailure";
import type { SyncQueueItem } from "./syncQueueService";
import { planDrain } from "./queueV2";
import { defaultPushV2Client, type PushV2Client, type PushV2Verdict } from "./pushV2Client";

type StorageLike = Pick<typeof sqliteStorage, "findAll" | "insertRecord">;

export interface DrainOutcome {
  accepted: number;
  duplicate: number;
  rejected: number;
  conflict: number;
  /** A barcode clash parked for a person to merge, not a delivered duplicate. */
  mergeOffer: number;
  sent: number;
  waiting: number;
  /** The device credential was refused; the drain stopped without verdicts. */
  paused: boolean;
  /** A network fault (not a refusal); the caller reschedules the queue. */
  transportError?: string;
}

const EMPTY: DrainOutcome = {
  accepted: 0,
  duplicate: 0,
  rejected: 0,
  conflict: 0,
  mergeOffer: 0,
  sent: 0,
  waiting: 0,
  paused: false,
};

/**
 * SYNC-107/108: drains the queue through the v2 door, one item at a time, in
 * store-sequence order, and files the verdict where the Sync centre can read it.
 * A refused item never disappears; a transport fault records no verdicts at all.
 */
export class QueueV2Drainer {
  constructor(
    private client: PushV2Client = defaultPushV2Client,
    private storage: StorageLike = sqliteStorage
  ) {}

  async drain(now: number = Date.now()): Promise<DrainOutcome> {
    const rows = await this.storage.findAll<SyncQueueItem>("sync_queue");

    // The barrier is read from the whole queue — a refused master may be the
    // very row a due filter would have dropped.
    const plan = planDrain(rows);
    const drainable = plan.drainable.filter((row) => {
      if (row.status === "pending") return true;
      if (row.status === "failed") {
        if (row.stranded_refused || row.conflict_state === "open" || row.conflict_state === "rejected") return false;
        return !row.next_retry_at || row.next_retry_at <= now;
      }
      return false;
    });

    const { waiting } = plan;
    const outcome: DrainOutcome = { ...EMPTY, waiting: waiting.length };

    drainLoop: for (const item of drainable) {
      const previousStatus = item.status;
      item.status = "in_progress";
      await this.save(item);

      let response;
      try {
        const payload = JSON.parse(item.payload_json) as Record<string, unknown>;
        response = await this.client.pushItem(
          {
            entity_type: item.entity_type,
            action: item.action,
            entity_id: item.entity_id,
            payload,
            ...(item.base_version ? { base_version: item.base_version } : {}),
          },
          item.queue_id ?? item.id
        );
      } catch (error) {
        // No verdict was given. Put the row back exactly as it was; the caller
        // decides whether the whole queue waits (transport) or the till pauses
        // (credential refused).
        item.status = previousStatus;
        await this.save(item);

        if (error instanceof DeviceAuthError) {
          outcome.paused = true;
          break;
        }

        outcome.transportError = error instanceof Error ? error.message : String(error);
        break;
      }

      const verdict: PushV2Verdict = response.verdict;
      item.server_response = verdict as unknown as Record<string, unknown>;

      switch (verdict.status) {
        case "accepted":
          item.status = "synced";
          item.last_error = undefined;
          await this.save(item);
          outcome.accepted++;
          break;

        case "duplicate":
          if (verdict.merge_offer && verdict.duplicate_of) {
            // A second product wears this barcode. It is not a delivery of the
            // same item, so it must not be waved through: it waits for a person
            // to merge it into the surviving product.
            item.status = "failed";
            item.conflict_state = "merge_offer";
            item.next_retry_at = undefined;
            item.last_error = "Another product already has this barcode.";
            await this.storage.insertRecord("sync_conflicts", `${item.queue_id ?? item.id}`, {
              queue_id: item.queue_id ?? item.id,
              entity_type: item.entity_type,
              entity_id: item.entity_id,
              server_version: verdict.server_version ?? null,
              local_fields: JSON.stringify({}),
              server_fields: JSON.stringify(verdict.duplicate_of),
              state: "merge_offer",
              created_at: Date.now(),
            });
            await this.save(item);
            outcome.mergeOffer++;
            // Everything behind this master waits for the merge, exactly as
            // it would wait behind a refused one.
            break drainLoop;
          }
          item.status = "synced";
          item.last_error = undefined;
          await this.save(item);
          outcome.duplicate++;
          break;

        case "rejected":
          item.status = "failed";
          item.stranded_refused = true;
          item.conflict_state = "rejected";
          item.next_retry_at = undefined;
          item.last_error = this.reasonOf(verdict);
          await this.save(item);
          outcome.rejected++;
          break;

        case "conflict":
          item.status = "failed";
          item.conflict_state = "open";
          item.next_retry_at = undefined;
          item.last_error = "Conflict: the server and this till changed the same field.";
          await this.storage.insertRecord("sync_conflicts", `${item.queue_id ?? item.id}`, {
            queue_id: item.queue_id ?? item.id,
            entity_type: item.entity_type,
            entity_id: item.entity_id,
            server_version: verdict.server_version ?? null,
            local_fields: JSON.stringify(this.sideOf(verdict.diff, "local")),
            server_fields: JSON.stringify(this.sideOf(verdict.diff, "server")),
            state: "open",
            created_at: Date.now(),
          });
          await this.save(item);
          outcome.conflict++;
          break;
      }
    }

    outcome.sent = outcome.accepted + outcome.duplicate;

    return outcome;
  }

  private sideOf(
    diff: Record<string, { local: unknown; server: unknown }> | undefined,
    side: "local" | "server"
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [field, values] of Object.entries(diff ?? {})) {
      out[field] = values[side];
    }

    return out;
  }

  private reasonOf(verdict: PushV2Verdict): string {
    if (verdict.message) return verdict.message;
    if (verdict.field_errors) {
      const first = Object.values(verdict.field_errors)[0];
      if (Array.isArray(first) && first.length > 0) return String(first[0]);
    }

    return verdict.reason ? `Refused: ${verdict.reason}` : "Refused by the store server.";
  }

  private async save(item: SyncQueueItem): Promise<void> {
    await this.storage.insertRecord("sync_queue", item.id, item as unknown as Record<string, unknown>);
  }
}