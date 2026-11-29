import React from "react";
import { Wifi, WifiOff } from "lucide-react";

/** SYNC-112 / T6.6: one row of the admin per-counter sync health table. */
export interface CounterSyncHealthRow {
  id?: number;
  counter_code?: string;
  counter_name?: string;
  is_online?: boolean;
  status_display?: string;
  sync_pull_seq?: number | null;
  sync_lag?: number | null;
  sync_pull_age_seconds?: number | null;
  sync_push_age_seconds?: number | null;
  sync_pending?: number | null;
  sync_failures?: number | null;
  sync_conflicts?: number | null;
  offline_since?: string | null;
}

export function formatAge(seconds?: number | null): string {
  if (seconds === null || seconds === undefined) return "Never reported";
  if (seconds < 60) return `${Math.round(seconds)}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

const number = (value?: number | null) =>
  value === null || value === undefined ? "—" : String(value);

export const CounterSyncHealthTable: React.FC<{
  counters: CounterSyncHealthRow[];
  onResync?: (row: CounterSyncHealthRow) => void;
}> = ({ counters, onResync }) => {
  if (counters.length === 0) {
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-400">
        No counters are registered for this store yet.
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
      <table className="w-full text-xs text-left text-slate-600 dark:text-slate-300">
        <thead className="bg-slate-50 dark:bg-slate-800/50 text-slate-500 uppercase text-[10px] font-semibold border-b border-slate-200 dark:border-slate-800">
          <tr>
            <th className="px-4 py-3">Counter</th>
            <th className="px-4 py-3 text-center">Reach</th>
            <th className="px-4 py-3">Last pull</th>
            <th className="px-4 py-3 text-center">Behind by</th>
            <th className="px-4 py-3">Last push</th>
            <th className="px-4 py-3 text-center">Waiting</th>
            <th className="px-4 py-3 text-center">Failed</th>
            <th className="px-4 py-3 text-center">Decisions</th>
            <th className="px-4 py-3">Dark since</th>
            {onResync && <th className="px-4 py-3 text-right">Actions</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {counters.map((counter) => (
            <tr key={counter.counter_code || counter.counter_name} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40">
              <td className="px-4 py-3">
                <div className="font-bold text-slate-900 dark:text-white">{counter.counter_code || "—"}</div>
                <div className="text-[10px] text-slate-400">{counter.counter_name || ""}</div>
              </td>
              <td className="px-4 py-3 text-center">
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                    counter.is_online
                      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400"
                      : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {counter.is_online ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                  {counter.is_online ? "Online" : "Offline"}
                </span>
              </td>
              <td className="px-4 py-3 font-mono text-[11px]">{formatAge(counter.sync_pull_age_seconds)}</td>
              <td className="px-4 py-3 text-center font-mono">
                {number(counter.sync_lag)}
                {counter.sync_lag !== null && counter.sync_lag !== undefined && counter.sync_lag > 0 && (
                  <span className="ml-1 text-amber-600" title="Changes the store has that this counter has not received yet">
                    lagging
                  </span>
                )}
              </td>
              <td className="px-4 py-3 font-mono text-[11px]">{formatAge(counter.sync_push_age_seconds)}</td>
              <td className="px-4 py-3 text-center font-mono">{number(counter.sync_pending)}</td>
              <td className="px-4 py-3 text-center font-mono">
                {number(counter.sync_failures)}
              </td>
              <td className="px-4 py-3 text-center font-mono">{number(counter.sync_conflicts)}</td>
              <td className="px-4 py-3 font-mono text-[11px]">
                {counter.offline_since ? new Date(counter.offline_since).toLocaleString() : "—"}
              </td>
              {onResync && (
                <td className="px-4 py-3 text-right">
                  <button
                    onClick={() => onResync(counter)}
                    className="px-2.5 py-1 bg-brand-600 hover:bg-brand-500 text-white font-bold rounded-lg text-[10px] shadow-xs"
                  >
                    Resync
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};