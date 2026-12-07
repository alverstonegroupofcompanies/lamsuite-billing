import React from "react";
import { Activity, AlertTriangle, CheckCircle2, WifiOff } from "lucide-react";

export interface CounterHealthRow {
  counter_id?: number;
  id?: number;
  counter_code: string;
  counter_name: string;
  status: string;
  is_online?: boolean;
  latency_ms?: number | null;
  last_beat_at?: string | null;
  last_error_code?: string | null;
  last_error_at?: string | null;
  app_version?: string | null;
}

export function formatAge(iso?: string | null): string {
  if (!iso) return "never";
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms) || ms < 0) return "just now";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

export const CounterHealthTable: React.FC<{ counters: CounterHealthRow[] }> = ({ counters }) => {
  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Activity className="w-4 h-4 text-emerald-400" />
          Counter Connection Health
        </div>
        <span className="text-xs text-slate-400">{counters.length} counter(s)</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="text-xs uppercase text-slate-400 bg-slate-950/60 border-b border-slate-800">
            <tr>
              <th className="px-4 py-2.5">Counter</th>
              <th className="px-4 py-2.5">Connection</th>
              <th className="px-4 py-2.5">Latency</th>
              <th className="px-4 py-2.5">Last Heartbeat</th>
              <th className="px-4 py-2.5">App Version</th>
              <th className="px-4 py-2.5">Last Error</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {counters.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                  No counters found for this store.
                </td>
              </tr>
            ) : (
              counters.map((counter) => {
                const connected = Boolean(counter.is_online);
                const key = counter.counter_id ?? counter.id ?? counter.counter_code;
                return (
                  <tr key={key} className="hover:bg-slate-800/30">
                    <td className="px-4 py-3">
                      <div className="font-medium text-white">{counter.counter_name}</div>
                      <div className="text-xs font-mono text-slate-400">{counter.counter_code}</div>
                    </td>
                    <td className="px-4 py-3">
                      {connected ? (
                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Connected
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium bg-slate-800 text-slate-400 border border-slate-700">
                          <WifiOff className="w-3.5 h-3.5" />
                          Disconnected
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-300">
                      {counter.latency_ms != null ? `${counter.latency_ms} ms` : "—"}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-300">
                      {formatAge(counter.last_beat_at)}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-400">
                      {counter.app_version ? `v${counter.app_version}` : "—"}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {counter.last_error_code ? (
                        <span className="inline-flex items-center gap-1 text-amber-400 font-mono">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          {counter.last_error_code}
                        </span>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
