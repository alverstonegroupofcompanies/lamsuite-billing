import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Clock, RefreshCw, ShieldCheck } from "lucide-react";
import { api } from "../services/api";
import { useAuth } from "../context/AuthContext";
import { CounterHealthTable, type CounterHealthRow } from "../components/CounterHealthTable";

interface WriteRow {
  id: number;
  store_id: number;
  idempotency_key: string;
  entity_type: string;
  status: string;
  outcome: string;
  document_number?: string | null;
  document_id?: number | null;
  reason?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

interface ConnectionEventRow {
  id: number;
  counter_id: number;
  counter_code?: string | null;
  counter_name?: string | null;
  kind: string;
  detail?: Record<string, unknown> | null;
  occurred_at: string;
}

interface UpgradeStatusResponse {
  ready_for_cutover: boolean;
  min_required_version: string;
  outstanding_writes: Array<Record<string, unknown>>;
  outdated_counters: Array<Record<string, unknown>>;
}

export const SavesHealthPage: React.FC = () => {
  const { activeStore, isAllStores } = useAuth();
  const selectedStoreId = !isAllStores && activeStore ? String(activeStore.id) : "all";
  const [activeTab, setActiveTab] = useState<"writes" | "health">("writes");
  const [statusFilter, setStatusFilter] = useState<"all" | "failed" | "in_progress" | "resolved">("all");
  const [writes, setWrites] = useState<WriteRow[]>([]);
  const [summary, setSummary] = useState({ failed: 0, in_progress: 0, resolved: 0 });
  const [counters, setCounters] = useState<CounterHealthRow[]>([]);
  const [events, setEvents] = useState<ConnectionEventRow[]>([]);
  const [upgradeStatus, setUpgradeStatus] = useState<UpgradeStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const storeQuery = selectedStoreId && selectedStoreId !== "all" ? `store_id=${selectedStoreId}` : "";
      const [writesRes, healthRes, upgradeRes] = await Promise.all([
        api.get<{ data: WriteRow[]; summary: { failed: number; in_progress: number; resolved: number } }>(
          `/admin/writes?status=${statusFilter}${storeQuery ? `&${storeQuery}` : ""}`
        ),
        api.get<{ counters: CounterHealthRow[]; events: ConnectionEventRow[] }>(
          `/admin/connection-health${storeQuery ? `?${storeQuery}` : ""}`
        ),
        api.get<UpgradeStatusResponse>(`/admin/upgrade-status${storeQuery ? `?${storeQuery}` : ""}`),
      ]);
      setWrites(writesRes.data ?? []);
      setSummary(writesRes.summary ?? { failed: 0, in_progress: 0, resolved: 0 });
      setCounters(healthRes.counters ?? []);
      setEvents(healthRes.events ?? []);
      setUpgradeStatus(upgradeRes ?? null);
    } finally {
      setLoading(false);
    }
  }, [selectedStoreId, statusFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-white">Saves &amp; Connection Health</h1>
          <p className="text-sm text-slate-400">
            Monitor failed or uncertain idempotent saves, counter heartbeats, and connection drops.
          </p>
        </div>
        <button
          onClick={() => void loadData()}
          className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-sm text-white border border-slate-700"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {upgradeStatus && !upgradeStatus.ready_for_cutover && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Pre-cutover flush in progress</div>
            <div className="text-xs text-amber-300/90 mt-0.5">
              {upgradeStatus.outstanding_writes.length} outstanding write(s),{" "}
              {upgradeStatus.outdated_counters.length} counter(s) below v{upgradeStatus.min_required_version}.
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400 uppercase">Failed Saves</div>
          <div className="text-2xl font-bold text-rose-400 mt-1">{summary.failed}</div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400 uppercase">Uncertain / In Progress</div>
          <div className="text-2xl font-bold text-amber-400 mt-1">{summary.in_progress}</div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400 uppercase">Resolved Saves</div>
          <div className="text-2xl font-bold text-emerald-400 mt-1">{summary.resolved}</div>
        </div>
      </div>

      <div className="flex items-center gap-2 border-b border-slate-800 pb-2">
        <button
          onClick={() => setActiveTab("writes")}
          className={`px-3 py-1.5 rounded-lg text-sm font-medium ${
            activeTab === "writes" ? "bg-blue-600 text-white" : "text-slate-400 hover:text-white"
          }`}
        >
          Failed &amp; Uncertain Saves
        </button>
        <button
          onClick={() => setActiveTab("health")}
          className={`px-3 py-1.5 rounded-lg text-sm font-medium ${
            activeTab === "health" ? "bg-blue-600 text-white" : "text-slate-400 hover:text-white"
          }`}
        >
          Connection Health
        </button>
      </div>

      {activeTab === "writes" ? (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            {(["all", "failed", "in_progress", "resolved"] as const).map((status) => (
              <button
                key={status}
                onClick={() => setStatusFilter(status)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium border ${
                  statusFilter === status
                    ? "bg-slate-800 text-white border-slate-600"
                    : "text-slate-400 border-slate-800 hover:text-white"
                }`}
              >
                {status.replace("_", " ")}
              </button>
            ))}
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="text-xs uppercase text-slate-400 bg-slate-950/60 border-b border-slate-800">
                <tr>
                  <th className="px-4 py-2.5">Key</th>
                  <th className="px-4 py-2.5">Entity</th>
                  <th className="px-4 py-2.5">Document #</th>
                  <th className="px-4 py-2.5">Outcome</th>
                  <th className="px-4 py-2.5">Reason</th>
                  <th className="px-4 py-2.5">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {writes.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      <ShieldCheck className="w-5 h-5 mx-auto mb-1 text-emerald-400" />
                      No matching idempotent writes.
                    </td>
                  </tr>
                ) : (
                  writes.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-800/30">
                      <td className="px-4 py-3 font-mono text-xs text-slate-300">{row.idempotency_key}</td>
                      <td className="px-4 py-3 text-slate-200">{row.entity_type}</td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-300">
                        {row.document_number || "—"}
                      </td>
                      <td className="px-4 py-3">
                        {row.outcome === "saved" ? (
                          <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" /> saved
                          </span>
                        ) : row.outcome === "in_progress" ? (
                          <span className="inline-flex items-center gap-1 text-xs text-amber-400">
                            <Clock className="w-3.5 h-3.5" /> in progress
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs text-rose-400">
                            <AlertCircle className="w-3.5 h-3.5" /> not saved
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-300">{row.reason || "—"}</td>
                      <td className="px-4 py-3 text-xs text-slate-400">
                        {row.updated_at ? new Date(row.updated_at).toLocaleString() : "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          <CounterHealthTable counters={counters} />
          <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 text-sm font-semibold text-white">
              Recent Connection Drops &amp; Events
            </div>
            <div className="divide-y divide-slate-800/80">
              {events.length === 0 ? (
                <div className="px-4 py-6 text-center text-sm text-slate-500">
                  No recent connection events recorded.
                </div>
              ) : (
                events.map((ev) => (
                  <div key={ev.id} className="px-4 py-3 flex items-center justify-between text-sm">
                    <div>
                      <span className="font-mono text-xs text-slate-300 mr-2">
                        {ev.counter_code || `#${ev.counter_id}`}
                      </span>
                      <span className="text-slate-200 font-medium">{ev.kind}</span>
                    </div>
                    <span className="text-xs text-slate-400">
                      {new Date(ev.occurred_at).toLocaleString()}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
