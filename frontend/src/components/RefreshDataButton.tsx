import React, { useState } from "react";
import { RefreshCw } from "lucide-react";
import { masterReplica } from "../lib/data/masterReplica";

/** Reads products, batches and parties again from the server, for when a screen looks out of date. */
export const RefreshDataButton: React.FC = () => {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const label =
    state === "busy" ? "Refreshing data…"
    : state === "failed" ? "Refresh failed. Click to try again"
    : "Refresh data";

  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={state === "busy"}
      onClick={() => {
        setState("busy");
        void masterReplica.refresh().then((ok) => setState(ok ? "idle" : "failed"));
      }}
      className={`ui-focus flex h-8 w-8 items-center justify-center rounded hover:bg-surface-hover disabled:opacity-60 ${state === "failed" ? "text-danger" : "text-ink-2"}`}
    >
      <RefreshCw className={`h-4 w-4 ${state === "busy" ? "animate-spin" : ""}`} />
    </button>
  );
};
