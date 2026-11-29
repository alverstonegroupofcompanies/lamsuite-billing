import { syncCursorStore } from "./syncCursorStore";
import { pullAndApply, type PullClient } from "./deltaPullService";
import { BackendPullClient } from "./syncRuntime";
import { reloadTypeSnapshot, type SnapshotPage } from "./resyncReload";

/**
 * SYN-002 / T6.7: the owner's resync command arrives on the heartbeat. The till
 * re-fetches exactly what was asked — one type via the atomic snapshot swap, or
 * every type via a cursor reset — and records when it started and how it ended,
 * in a queue the next heartbeat carries back.
 */
export interface SyncResyncCommand {
  id: number;
  type?: string | null;
  action?: string;
}

export interface CommandAck {
  id: number;
  stage: "started" | "finished";
  outcome?: string;
}

const pendingAcks: CommandAck[] = [];

export function queueCommandAck(ack: CommandAck): void {
  pendingAcks.push(ack);
}

/** Acks not yet sent; the heartbeat body carries them and they are gone. */
export function drainCommandAcks(): CommandAck[] {
  if (pendingAcks.length === 0) return [];
  return pendingAcks.splice(0, pendingAcks.length);
}

export interface ResyncDeliveryDeps {
  storeId: string;
  pullClient?: PullClient;
  acknowledge?: (ack: CommandAck) => void;
  clearAll?: (storeId: string) => Promise<void>;
  /** Swap used by a one-type reload; defaults to the native atomic apply. */
  applySnapshot?: Parameters<typeof reloadTypeSnapshot>[0]["apply"];
}

export interface ResyncDeliveryResult {
  delivered: number;
  failed: number;
}

/** A snapshot page for one type, read from cursor zero regardless of the till's cursor. */
function pageFetcher(client: PullClient, storeId: string, type: string, onEpoch: (epoch: number) => void) {
  return async (cursor: number): Promise<SnapshotPage> => {
    const res = await client.pull(storeId, { [type]: cursor }, [type]);
    const epoch = Number(res.epoch);
    if (Number.isFinite(epoch) && epoch > 0) onEpoch(epoch);

    if (res.resync_required?.length) {
      const reasons = res.resync_required.map((r) => `${r.type}:${r.reason}`).join(", ");
      throw new Error(`server still asks for a resync (${reasons})`);
    }

    const page = res.changes[type];
    if (!page) return { rows: [], next_cursor: cursor, has_more: false };
    return page;
  };
}

export async function deliverResyncCommands(
  commands: SyncResyncCommand[] | null | undefined,
  deps: ResyncDeliveryDeps
): Promise<ResyncDeliveryResult> {
  const pullClient = deps.pullClient ?? new BackendPullClient();
  const acknowledge = deps.acknowledge ?? queueCommandAck;
  const clearAll = deps.clearAll ?? ((storeId: string) => syncCursorStore.clear(storeId));

  let delivered = 0;
  let failed = 0;

  for (const command of commands ?? []) {
    if (!command || typeof command.id !== "number") continue;

    acknowledge({ id: command.id, stage: "started" });
    try {
      if (command.type) {
        let epoch = 1;
        await reloadTypeSnapshot({
          storeId: deps.storeId,
          type: command.type,
          epoch: () => epoch,
          fetchPage: pageFetcher(pullClient, deps.storeId, command.type, (value) => (epoch = value)),
          apply: deps.applySnapshot,
        });
      } else {
        await clearAll(deps.storeId);
        await pullAndApply(deps.storeId, pullClient);
      }
      acknowledge({ id: command.id, stage: "finished", outcome: "ok" });
      delivered++;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      acknowledge({ id: command.id, stage: "finished", outcome: `failed: ${reason}` });
      failed++;
    }
  }

  return { delivered, failed };
}