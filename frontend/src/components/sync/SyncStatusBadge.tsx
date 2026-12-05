import { useEffect, useState } from "react";
import { AlertTriangle, RefreshCw, Wifi, WifiOff } from "lucide-react";
import {
  syncStatusStore,
  type SyncStatusSnapshot,
  type SyncStatusStore,
} from "../../lib/sync/syncStatusStore";

export function formatAge(ms: number | null): string {
  if (ms === null) return "never";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function titleFor(status: SyncStatusSnapshot): string {
  switch (status.state) {
    case "offline":
      return "No link to the store server. Nothing is kept back to send later — bills save when the link is back.";
    case "syncing":
      return "Syncing with the store server...";
    case "stale":
      return status.lastError
        ? `Sync problem: ${status.lastError}. Click to retry.`
        : `Last synced ${formatAge(status.ageMs)}. Click to sync now.`;
    default:
      return `In step with the store server (last pull ${formatAge(status.ageMs)}).`;
  }
}

const TONE: Record<SyncStatusSnapshot["state"], string> = {
  offline: "bg-red-50 text-red-700 border border-red-300 dark:bg-red-950/40 dark:text-red-400 dark:border-red-800",
  syncing: "bg-accent-soft text-accent border border-accent/30",
  stale:
    "bg-amber-50 text-amber-700 border border-amber-300 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800",
  synced: "bg-accent-soft text-accent border border-accent/20",
};

interface Props {
  store?: SyncStatusStore;
  onSync?: () => void;
}

/**
 * SYNC-110 / T6.3: the badge only claims "Synced" once nothing is running,
 * nothing failed, and the last pull is fresh. Everything else names the problem
 * instead.
 */
export function SyncStatusBadge({ store = syncStatusStore, onSync }: Props) {
  const [status, setStatus] = useState<SyncStatusSnapshot>(() => store.snapshot());

  useEffect(() => {
    setStatus(store.snapshot());
    const unsubscribe = store.subscribe(setStatus);
    // Nothing emits when the clock moves; ageing is what turns "Synced" stale.
    const ageing = window.setInterval(() => setStatus(store.snapshot()), 30_000);
    return () => {
      unsubscribe();
      window.clearInterval(ageing);
    };
  }, [store]);

  const ageText = status.ageMs !== null && status.ageMs >= 60_000 ? formatAge(status.ageMs) : null;

  return (
    <button
      type="button"
      onClick={() => {
        if (status.state !== "offline") onSync?.();
      }}
      title={titleFor(status)}
      data-sync-state={status.state}
      className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs cursor-pointer transition-colors shadow-2xs ${TONE[status.state]}`}
    >
      {status.state === "offline" && (
        <>
          <WifiOff className="h-3.5 w-3.5 text-red-600 dark:text-red-400 shrink-0 animate-pulse" />
          <span className="whitespace-nowrap font-semibold">Offline</span>
        </>
      )}
      {status.state === "syncing" && (
        <>
          <RefreshCw className="h-3.5 w-3.5 text-[var(--color-accent)] animate-spin shrink-0" />
          <span className="whitespace-nowrap font-semibold">Syncing...</span>
        </>
      )}
      {status.state === "stale" && (
        <>
          <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="whitespace-nowrap font-semibold">Out of date</span>
          {ageText && <span className="text-[10px] opacity-75 font-mono">{ageText.replace(" ago", "")}</span>}
        </>
      )}
      {status.state === "synced" && (
        <>
          <Wifi className="h-3.5 w-3.5 text-[var(--color-accent)] shrink-0" />
          <span className="whitespace-nowrap font-semibold">Synced</span>
          {ageText && <span className="text-[10px] opacity-75 font-mono">{ageText.replace(" ago", "")}</span>}
        </>
      )}
    </button>
  );
}