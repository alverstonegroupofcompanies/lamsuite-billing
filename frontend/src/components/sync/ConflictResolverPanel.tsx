import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Check, RotateCcw, Server, Store } from "lucide-react";
import {
  syncConflictStore,
  type ConflictChoice,
  type SyncConflictView,
} from "../../lib/sync/syncConflictStore";
import { syncQueueService } from "../../lib/sync/syncQueueService";

interface Props {
  store?: typeof syncConflictStore;
  pushNow?: () => Promise<unknown>;
  onResolved?: () => void;
}

const LABELS: Record<string, string> = {
  product: "Product",
  product_batch: "Batch",
  party: "Party",
  customer: "Customer",
  supplier: "Supplier",
  price_list: "Price list",
  salesperson: "Salesperson",
  lookup: "Lookup",
};

function show(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * SYNC-108 / T5.5: nobody's clock decides who wins. The till shows each field
 * as the till has it beside the server's copy, and a person picks a side; a
 * change refused because the server row is gone offers a deliberate restore.
 */
export function ConflictResolverPanel({ store = syncConflictStore, pushNow, onResolved }: Props) {
  const [conflicts, setConflicts] = useState<SyncConflictView[]>([]);
  const [refused, setRefused] = useState<SyncConflictView[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setConflicts(await store.listOpen());
    setRefused(await store.listRefused());
  }, [store]);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const resolve = async (queueId: string, choice: ConflictChoice) => {
    setBusy(queueId);
    setError(null);
    try {
      await store.resolve(queueId, choice);
      await load();
      await (pushNow ? pushNow() : syncQueueService.processQueue()).catch(() => {});
      onResolved?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const label = (type: string) => LABELS[type] ?? type;

  if (conflicts.length === 0 && refused.length === 0) {
    return null;
  }

  return (
    <div className="rounded-card border border-amber-300/70 dark:border-amber-700/60 bg-amber-50/60 dark:bg-amber-950/20 p-4 shadow-xs">
      <div className="flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 text-amber-600" />
        <h3 className="text-sm font-bold text-text-main">Changes needing a decision</h3>
        <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300">
          {conflicts.length + refused.length}
        </span>
      </div>
      <p className="text-xs text-text-muted mt-0.5">
        These changes happened both here and on the store server. Nothing is sent until someone picks a side.
      </p>

      {error && <p className="mt-2 text-xs text-rose-600">{error}</p>}

      <div className="mt-3 space-y-3">
        {conflicts.map((conflict) => (
          <div
            key={conflict.queueId}
            data-testid={`conflict-${conflict.queueId}`}
            className="rounded-btn border border-border-main bg-surface p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-text-main">
                {label(conflict.entityType)} · {conflict.entityId}
              </span>
              {conflict.serverVersion != null && (
                <span className="text-[11px] text-text-muted">server version {conflict.serverVersion}</span>
              )}
            </div>

            {conflict.state === "merge_offer" ? (
              <>
                <p className="mt-1 text-xs text-text-muted">
                  The store server already has a product with this barcode
                  {conflict.duplicateOf?.barcode ? ` (${show(conflict.duplicateOf.barcode)})` : ""}. Merging moves
                  the queued bills onto the server's product and removes this till's duplicate.
                </p>
                <button
                  onClick={() => resolve(conflict.queueId, "merge_into_server")}
                  disabled={busy === conflict.queueId}
                  className="mt-2 flex items-center gap-1.5 rounded-btn bg-accent px-2.5 py-1 text-xs font-semibold text-white hover:bg-accent/90 disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" /> Merge into the server's product
                </button>
              </>
            ) : (
              <>

            <table className="mt-2 w-full text-xs">
              <thead>
                <tr className="text-text-muted">
                  <th className="text-left font-semibold py-1">Field</th>
                  <th className="text-left font-semibold py-1">
                    <span className="inline-flex items-center gap-1"><Store className="h-3 w-3" /> This till</span>
                  </th>
                  <th className="text-left font-semibold py-1">
                    <span className="inline-flex items-center gap-1"><Server className="h-3 w-3" /> Store server</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {conflict.fields.map((field) => (
                  <tr key={field} className="border-t border-border-main/50">
                    <td className="py-1 font-mono text-text-muted">{field}</td>
                    <td className="py-1 text-text-main">{show(conflict.local[field])}</td>
                    <td className="py-1 text-text-main">{show(conflict.server[field])}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                onClick={() => resolve(conflict.queueId, "keep_local")}
                disabled={busy === conflict.queueId}
                className="flex items-center gap-1.5 rounded-btn bg-accent px-2.5 py-1 text-xs font-semibold text-white hover:bg-accent/90 disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" /> Keep this till's values
              </button>
              <button
                onClick={() => resolve(conflict.queueId, "keep_server")}
                disabled={busy === conflict.queueId}
                className="flex items-center gap-1.5 rounded-btn border border-border-main bg-surface px-2.5 py-1 text-xs font-semibold text-text-main hover:bg-canvas disabled:opacity-50"
              >
                <Server className="h-3.5 w-3.5" /> Keep the server's values
              </button>
            </div>
              </>
            )}
          </div>
        ))}

        {refused.map((item) => (
          <div
            key={item.queueId}
            data-testid={`refused-${item.queueId}`}
            className="rounded-btn border border-border-main bg-surface p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-text-main">
                {LABELS[item.entityType] ?? item.entityType} · {item.entityId}
              </span>
              <span className="text-[11px] text-text-muted">refused by the server</span>
            </div>
            <p className="mt-1 text-xs text-text-muted">
              {item.restoreOffer
                ? "This record was deleted on the store server after this till last saw it. Restoring puts this till's copy back."
                : "The server refused this change. Fix it in the master screen and it will be sent again."}
            </p>
            {item.restoreOffer && (
              <button
                onClick={() => resolve(item.queueId, "restore")}
                disabled={busy === item.queueId}
                className="mt-2 flex items-center gap-1.5 rounded-btn bg-accent px-2.5 py-1 text-xs font-semibold text-white hover:bg-accent/90 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Restore this record
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}