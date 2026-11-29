import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Clock, RefreshCw } from "lucide-react";
import { sqliteStorage } from "../lib/db/sqliteStorage";
import { storeRegistryService } from "../lib/auth/storeRegistryService";
import { syncQueueService, type SyncQueueItem } from "../lib/sync/syncQueueService";
import { syncCursorStore, type SyncCursor } from "../lib/sync/syncCursorStore";
import { syncStatusStore } from "../lib/sync/syncStatusStore";
import { currentSyncRuntime } from "../lib/sync/counterSyncRuntime";
import { PHASE_TYPES } from "../lib/sync/syncRuntime";
import { ConflictResolverPanel } from "../components/sync/ConflictResolverPanel";
import { SyncStatusBadge, formatAge } from "../components/sync/SyncStatusBadge";
import type { SyncRuntime } from "../lib/sync/syncRuntime";

const PULLED_TYPES = [...new Set([...PHASE_TYPES.critical, ...PHASE_TYPES.masters])].sort();

const STATUS_TONE: Record<string, string> = {
  pending: "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  in_progress: "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300",
  failed: "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300",
  synced: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300",
};

interface Props {
  runtime?: Pick<SyncRuntime, "triggers"> | null;
  onSyncFallback?: () => Promise<unknown>;
  storeId?: string;
}

/**
 * SYNC-111 / T6.4: everything the counter can say about its own sync in one
 * place — what is waiting, what failed and why, what needs a decision, how old
 * each type's cursor is, and one button that runs the same pipeline the boot
 * and the notice channel use.
 */
export function SyncCentrePage({ runtime, onSyncFallback, storeId: storeIdProp }: Props) {
  const storeId = storeIdProp ?? String(storeRegistryService.getActiveStore()?.id || "");
  const [queue, setQueue] = useState<SyncQueueItem[]>([]);
  const [cursors, setCursors] = useState<Record<string, SyncCursor>>({});
  const [status, setStatus] = useState(() => syncStatusStore.snapshot());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    setQueue(await sqliteStorage.findAll<SyncQueueItem>("sync_queue"));
    setCursors(await syncCursorStore.all(storeId));
    setStatus(syncStatusStore.snapshot());
  }, [storeId]);

  useEffect(() => {
    load().catch(() => {});
    const unsubscribe = syncStatusStore.subscribe(setStatus);
    const ageing = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      unsubscribe();
      window.clearInterval(ageing);
    };
  }, [load]);

  const syncNow = async () => {
    setBusy(true);
    setError(null);
    try {
      const target = runtime === undefined ? currentSyncRuntime() : runtime;
      if (target) {
        await target.triggers.syncNow();
      } else {
        await (onSyncFallback ? onSyncFallback() : syncQueueService.processQueue());
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      await load().catch(() => {});
    }
  };

  const waiting = queue.filter((q) => q.status !== "synced");
  const failed = queue.filter((q) => q.status === "failed");
  const needingDecision = queue.filter(
    (q) => q.conflict_state === "open" || q.conflict_state === "merge_offer" || q.conflict_state === "rejected"
  );

  const types = [...new Set([...PULLED_TYPES, ...Object.keys(cursors), ...Object.keys(status.types)])].sort();

  return (
    <div className="space-y-6 p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-base font-bold text-text-main">
            <RefreshCw className="h-5 w-5 text-accent" />
            <span>Sync centre</span>
            <SyncStatusBadge onSync={syncNow} />
          </h1>
          <p className="mt-0.5 text-xs text-text-muted">
            What this counter has received, what it still owes the store server, and what needs a person.
          </p>
        </div>
        <button
          type="button"
          onClick={syncNow}
          disabled={busy}
          className="flex items-center gap-1.5 rounded-btn bg-accent px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-accent/90 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
          <span>{busy ? "Syncing..." : "Sync now"}</span>
        </button>
      </div>

      {error && <p className="text-xs text-rose-600">{error}</p>}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="rounded-card border border-border-main bg-surface p-3.5 shadow-xs">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Waiting to send</span>
          <p className="mt-1 text-2xl font-bold text-amber-600">{waiting.length}</p>
        </div>
        <div className="rounded-card border border-border-main bg-surface p-3.5 shadow-xs">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Failed</span>
          <p className="mt-1 text-2xl font-bold text-rose-600">{failed.length}</p>
        </div>
        <div className="rounded-card border border-border-main bg-surface p-3.5 shadow-xs">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Need a decision</span>
          <p className="mt-1 text-2xl font-bold text-amber-600">{needingDecision.length}</p>
        </div>
        <div className="rounded-card border border-border-main bg-surface p-3.5 shadow-xs">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Last pull</span>
          <p className="mt-1 text-base font-bold text-text-main">
            {status.ageMs === null ? "Never" : formatAge(status.ageMs)}
          </p>
          {status.lastError && <span className="text-[11px] text-rose-600">{status.lastError}</span>}
        </div>
      </div>

      <ConflictResolverPanel onResolved={() => load().catch(() => {})} />

      <div className="rounded-card border border-border-main bg-surface shadow-xs">
        <div className="flex items-center gap-2 border-b border-border-main px-4 py-2.5">
          <Clock className="h-4 w-4 text-text-muted" />
          <h2 className="text-sm font-bold text-text-main">Received from the store server</h2>
        </div>
        <table className="w-full text-xs">
          <thead>
            <tr className="text-text-muted">
              <th className="px-4 py-2 text-left font-semibold">Type</th>
              <th className="px-4 py-2 text-left font-semibold">Cursor</th>
              <th className="px-4 py-2 text-left font-semibold">Epoch</th>
              <th className="px-4 py-2 text-left font-semibold">Last received</th>
              <th className="px-4 py-2 text-left font-semibold">Last result</th>
            </tr>
          </thead>
          <tbody>
            {types.map((type) => {
              const cursor = cursors[type];
              const result = status.types[type];
              const age = cursor ? Math.max(0, now - cursor.updated_at) : null;
              return (
                <tr key={type} className="border-t border-border-main/50">
                  <td className="px-4 py-2 font-mono text-text-main">{type}</td>
                  <td className="px-4 py-2 font-mono text-text-main">{cursor ? cursor.seq : "—"}</td>
                  <td className="px-4 py-2 font-mono text-text-muted">{cursor ? cursor.epoch : "—"}</td>
                  <td className="px-4 py-2 text-text-main">{age === null ? "Never" : formatAge(age)}</td>
                  <td className="px-4 py-2 text-text-main">
                    {result?.error ? <span className="text-rose-600">{result.error}</span> : result ? "OK" : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="rounded-card border border-border-main bg-surface shadow-xs">
        <div className="flex items-center gap-2 border-b border-border-main px-4 py-2.5">
          <AlertCircle className="h-4 w-4 text-text-muted" />
          <h2 className="text-sm font-bold text-text-main">Owed to the store server</h2>
          <span className="text-[11px] text-text-muted">{waiting.length} item(s)</span>
        </div>
        {waiting.length === 0 ? (
          <p className="px-4 py-3 text-xs text-text-muted">Nothing is waiting. Every change has been taken by the server.</p>
        ) : (
          <ul className="divide-y divide-border-main/50">
            {waiting.map((item) => (
              <li key={item.queue_id || item.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs">
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${STATUS_TONE[item.status]}`}>
                  {item.status}
                </span>
                <span className="font-semibold text-text-main">
                  {item.entity_type} · {item.entity_id}
                </span>
                <span className="text-text-muted">{item.action}</span>
                {item.last_error && <span className="text-rose-600">{item.last_error}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}