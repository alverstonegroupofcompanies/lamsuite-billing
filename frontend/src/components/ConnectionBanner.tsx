import { AlertTriangle, WifiOff } from "lucide-react";
import {
  connectionStore,
  OFFLINE_BANNER_TEXT,
  SLOW_BANNER_TEXT,
  type ConnectionStore,
} from "../lib/data/connectionStore";
import { useConnectionSnapshot } from "../lib/data/useConnection";

/**
 * ONL-002 — one full-width, non-modal bar. It says the link is gone and that
 * the bill is safe; it never covers the grid and never stops typing. The words
 * are fixed because the operator's training depends on them being the same
 * everywhere.
 */
export function ConnectionBanner({ store = connectionStore }: { store?: ConnectionStore }) {
  const connection = useConnectionSnapshot(store);

  if (connection.state === "online") return null;

  const offline = connection.state === "offline";

  return (
    <div
      role="status"
      aria-live="polite"
      data-connection-state={connection.state}
      className={
        offline
          ? "flex w-full shrink-0 items-center gap-2 border-b border-danger-line bg-danger-bg px-4 py-1.5 text-sm font-medium text-danger"
          : "flex w-full shrink-0 items-center gap-2 border-b border-warn-line bg-warn-bg px-4 py-1.5 text-sm font-medium text-warn"
      }
    >
      {offline ? (
        <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
      ) : (
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
      )}
      <span>{offline ? OFFLINE_BANNER_TEXT : SLOW_BANNER_TEXT}</span>
    </div>
  );
}
