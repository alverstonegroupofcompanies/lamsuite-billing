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
    <div className="min-h-screen flex items-center justify-center bg-surface text-ink p-6">
      <div className="max-w-lg w-full bg-surface border border-line rounded-2xl p-6 space-y-4">
        <h1 className="text-lg font-semibold text-ink">Upgrading to Online-Only LamSuite</h1>

        {status === "probing" && (
          <p className="text-sm text-ink-3">Checking for any pending local changes before upgrade…</p>
        )}

        {status === "flushing" && (
          <p className="text-sm text-ink-3">Uploading remaining local changes to the server…</p>
        )}

        {status === "blocked" && report && (
          <div className="space-y-3">
            <div className="p-3 rounded bg-danger-bg border border-danger-line text-sm text-danger">
              Upgrade stopped: {report.failed} item(s) could not be sent to the server. Manual handling is required before local data is removed.
            </div>
            <ul className="text-xs font-mono space-y-1 max-h-40 overflow-y-auto bg-surface p-3 rounded-lg border border-line">
              {report.outcomes
                .filter((o) => o.status === "failed" || o.status === "rejected")
                .map((o) => (
                  <li key={o.id} className="text-danger">
                    {o.idempotencyKey}: {o.error || o.status}
                  </li>
                ))}
            </ul>
            {onRetry && (
              <button
                onClick={onRetry}
                className="px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover text-sm font-medium text-accent-ink"
              >
                Retry Upload
              </button>
            )}
          </div>
        )}

        {status === "done" && (
          <div className="space-y-3">
            <div className="p-3 rounded bg-ok-bg border border-ok-line text-sm text-ok">
              Upgrade complete. {report?.pushed ?? 0} pending item(s) verified on server and legacy local database removed. Preferences and device token were preserved.
            </div>
            {onContinue && (
              <button
                onClick={onContinue}
                className="px-4 py-2 rounded-lg bg-surface hover:bg-surface-hover text-sm font-medium text-ink border border-line"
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
