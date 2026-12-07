import React from "react";
import type { FlushReport } from "../../lib/upgrade/upgradeFlushService";

interface UpgradeScreenProps {
  status: "probing" | "flushing" | "blocked" | "done";
  report: FlushReport | null;
  onRetry?: () => void;
  onContinue?: () => void;
}

export const UpgradeScreen: React.FC<UpgradeScreenProps> = ({
  status,
  report,
  onRetry,
  onContinue,
}) => {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-100 p-6">
      <div className="max-w-lg w-full bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4">
        <h1 className="text-lg font-bold text-white">Upgrading to Online-Only LamSuite</h1>

        {status === "probing" && (
          <p className="text-sm text-slate-300">Checking for any pending local changes before upgrade…</p>
        )}

        {status === "flushing" && (
          <p className="text-sm text-slate-300">Uploading remaining local changes to the server…</p>
        )}

        {status === "blocked" && report && (
          <div className="space-y-3">
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-sm text-rose-200">
              Upgrade stopped: {report.failed} item(s) could not be sent to the server. Manual handling is required before local data is removed.
            </div>
            <ul className="text-xs font-mono space-y-1 max-h-40 overflow-y-auto bg-slate-950 p-3 rounded-lg border border-slate-800">
              {report.outcomes
                .filter((o) => o.status === "failed" || o.status === "rejected")
                .map((o) => (
                  <li key={o.id} className="text-rose-300">
                    {o.idempotencyKey}: {o.error || o.status}
                  </li>
                ))}
            </ul>
            {onRetry && (
              <button
                onClick={onRetry}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-sm font-medium text-white"
              >
                Retry Upload
              </button>
            )}
          </div>
        )}

        {status === "done" && (
          <div className="space-y-3">
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-sm text-emerald-200">
              Upgrade complete. {report?.pushed ?? 0} pending item(s) verified on server and legacy local database removed. Preferences and device token were preserved.
            </div>
            {onContinue && (
              <button
                onClick={onContinue}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-sm font-medium text-white"
              >
                Continue to Online App
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
