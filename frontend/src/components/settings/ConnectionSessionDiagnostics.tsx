import React, { useEffect, useState } from "react";
import { RefreshCw, ShieldCheck, AlertTriangle } from "lucide-react";
import { getResolvedApiBaseUrl } from "../../config/env";
import { storeDeviceService } from "../../lib/auth/storeDeviceService";
import { getIpcBridge } from "../../lib/ipc/ipcBridge";
import { getLastAuthError, getRecentRequests, type RequestTraceEntry } from "../../lib/data/transport";

function maskToken(token: string | null): string {
  if (!token) return "Missing";
  if (token.length <= 10) return `${token.slice(0, 3)}…`;
  return `${token.slice(0, 7)}…${token.slice(-4)}`;
}

export const ConnectionSessionDiagnostics: React.FC = () => {
  const [maskedToken, setMaskedToken] = useState<string>("Checking...");
  const [registeredAt, setRegisteredAt] = useState<string>("—");
  const [tokenExpiryText, setTokenExpiryText] = useState<string>("Never expires");
  const [expiringSoon, setExpiringSoon] = useState<boolean>(false);
  const [counterLabel, setCounterLabel] = useState<string>("—");
  const [requests, setRequests] = useState<RequestTraceEntry[]>([]);
  const [lastError, setLastError] = useState(getLastAuthError());

  const refresh = async () => {
    const [token, profile] = await Promise.all([
      storeDeviceService.getDeviceToken().catch(() => null),
      storeDeviceService.getDeviceProfile().catch(() => null),
    ]);
    setMaskedToken(maskToken(token));
    setRegisteredAt(profile?.registered_at ? new Date(profile.registered_at).toLocaleString() : "—");
    if (profile?.token_expires_at) {
      const days = typeof profile.token_remaining_days === "number" ? ` (${profile.token_remaining_days} days left)` : "";
      setTokenExpiryText(`${new Date(profile.token_expires_at).toLocaleDateString()}${days}`);
      setExpiringSoon(Boolean(profile.token_expiring_soon));
    } else {
      setTokenExpiryText("Never expires");
      setExpiringSoon(false);
    }
    setCounterLabel(profile ? `${profile.counter_name} (${profile.counter_code}) · Store ${profile.store_id}` : "Unregistered");
    setRequests(getRecentRequests());
    setLastError(getLastAuthError());
  };

  useEffect(() => {
    void refresh();
  }, []);

  const runtime = getIpcBridge().runtime;
  const origin = typeof window !== "undefined" && window.location ? window.location.origin : "unknown";
  const apiUrl = getResolvedApiBaseUrl();

  return (
    <div className="rounded-lg border border-line bg-surface p-4 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-ok" />
          <div>
            <h3 className="text-xs font-semibold text-ink">Connection &amp; Session Diagnostics</h3>
            <p className="text-xs text-ink-3">Runtime endpoint, credential status, and recent API responses.</p>
          </div>
        </div>
        <button
          type="button"
          onClick={refresh}
          className="flex items-center gap-1 rounded border border-line px-2.5 py-1 text-xs font-semibold text-ink hover:bg-surface-subtle"
        >
          <RefreshCw className="h-3 w-3" />
          Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
        <div className="rounded bg-surface-subtle p-2.5">
          <div className="text-xs uppercase text-ink-3 font-semibold">API Base URL</div>
          <div className="font-mono text-ink break-all">{apiUrl}</div>
        </div>
        <div className="rounded bg-surface-subtle p-2.5">
          <div className="text-xs uppercase text-ink-3 font-semibold">App Origin / Runtime</div>
          <div className="font-mono text-ink break-all">{origin} ({runtime})</div>
        </div>
        <div className="rounded bg-surface-subtle p-2.5">
          <div className="text-xs uppercase text-ink-3 font-semibold">Device Token</div>
          <div className="font-mono text-ink">{maskedToken}</div>
        </div>
        <div className="rounded bg-surface-subtle p-2.5">
          <div className="text-xs uppercase text-ink-3 font-semibold">Counter / Token Expiry</div>
          <div className="text-ink">{counterLabel} · {tokenExpiryText}</div>
          <div className="text-xs text-ink-3">Claimed: {registeredAt}</div>
        </div>
      </div>

      {expiringSoon && (
        <div className="flex items-start gap-2 rounded border border-warn-line bg-warn-bg p-2.5 text-xs text-warn">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Counter Token Expiring Soon</div>
            <div>This counter&apos;s session expires within 7 days ({tokenExpiryText}). Ask the store owner to extend it in the Admin Panel.</div>
          </div>
        </div>
      )}

      {lastError && (
        <div className="flex items-start gap-2 rounded border border-danger-line bg-danger-bg p-2.5 text-xs text-danger">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Last Auth Error (HTTP {lastError.status} on {lastError.path})</div>
            <div>{lastError.message} · {new Date(lastError.at).toLocaleTimeString()}</div>
          </div>
        </div>
      )}

      {requests.length > 0 && (
        <div className="space-y-1">
          <div className="text-xs font-semibold text-ink-2">Recent Requests (last {requests.length})</div>
          <div className="max-h-44 overflow-y-auto rounded border border-line divide-y divide-line-soft text-xs font-mono">
            {requests.map((r, idx) => (
              <div key={`${r.at}-${idx}`} className="flex items-center justify-between gap-2 px-2.5 py-1">
                <span className="truncate text-ink">{r.method} {r.path}</span>
                <span className="shrink-0 text-ink-3">
                  token:{r.hasDeviceToken ? "yes" : "no"} · {r.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
