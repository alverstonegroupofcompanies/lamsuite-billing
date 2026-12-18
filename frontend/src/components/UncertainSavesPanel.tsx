import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, RotateCw } from "lucide-react";
import type { SaveOutcome } from "../lib/data/types";
import {
  uncertainSavesStore,
  type UncertainSave,
  type UncertainSavesStore,
} from "../lib/data/uncertainSavesStore";
import { writeResolver } from "../lib/data/writeResolver";

/**
 * ONL-010 / T3.7 — failed and uncertain saves, in one place. Each row keeps its
 * key; retry asks the same question again. A resolved row links to the
 * document the server named.
 */
export interface UncertainSavesPanelProps {
  store?: UncertainSavesStore;
  retry?: (row: UncertainSave) => Promise<SaveOutcome>;
}

export function UncertainSavesPanel({
  store = uncertainSavesStore,
  retry = (row) => writeResolver.run(row.command),
}: UncertainSavesPanelProps) {
  const [rows, setRows] = useState<UncertainSave[]>(() => store.list());
  const [resolved, setResolved] = useState<{ key: string; number: string | null; id: string | number } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    setRows(store.list());
    return store.subscribe(setRows);
  }, [store]);

  if (rows.length === 0 && !resolved) {
    return (
      <p className="text-xs text-ink-2">No failed or uncertain saves.</p>
    );
  }

  const runRetry = async (row: UncertainSave) => {
    setBusyKey(row.key);
    try {
      const outcome = await retry(row);
      if (outcome.status === "saved") {
        store.resolve(row.key);
        setResolved({
          key: row.key,
          number: outcome.document.number,
          id: outcome.document.id,
        });
      } else {
        store.record(row.command, outcome);
      }
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-1 text-xs">
      {resolved && (
        <div
          role="status"
          className="flex items-center gap-2 rounded border border-ok-line bg-ok-bg px-2 py-1"
        >
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>
            Filed as{" "}
            <a
              href={`/bills?invoice=${encodeURIComponent(String(resolved.id))}`}
              className="font-mono font-semibold underline"
            >
              {resolved.number ?? `#${resolved.id}`}
            </a>
          </span>
        </div>
      )}

      <ul aria-label="Failed and uncertain saves" className="divide-y divide-line">
        {rows.map((row) => (
          <li key={row.key} className="flex items-center justify-between gap-2 py-1">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block font-medium">{row.kind}</span>
                <span className="block truncate text-ink-2">
                  {row.reason}
                  {row.code ? ` (${row.code})` : ""}
                </span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => void runRetry(row)}
              disabled={busyKey === row.key}
              className="flex shrink-0 items-center gap-1 rounded border border-line px-2 py-0.5 font-medium"
            >
              <RotateCw className="h-3 w-3" aria-hidden="true" />
              {busyKey === row.key ? "Retrying…" : "Retry"}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
