import { Gauge, Wifi, WifiOff } from "lucide-react";
import { connectionStore, type ConnectionSnapshot, type ConnectionStore } from "../lib/data/connectionStore";
import { useConnectionSnapshot } from "../lib/data/useConnection";

/**
 * ONL-002 — the header's answer to "is the store server there?".
 *
 * Every word here comes from a measurement the shell already made (see
 * `ConnectionMonitor` in Layout): a number that was timed, or a probe that
 * failed. Before the first probe answers the chip says it is checking rather
 * than borrowing the store's optimistic default, because a till that claimed
 * "Connected" on its own say-so is how a counter ends up typing a bill into a
 * dead link.
 */

export const CHECKING_TEXT = "Checking link…";

export function indicatorTexts(snapshot: ConnectionSnapshot): { label: string; detail: string | null } {
  if (snapshot.state === "offline") return { label: "No connection", detail: null };
  if (snapshot.state === "slow") {
    return { label: "Slow link", detail: snapshot.latencyMs === null ? null : `${snapshot.latencyMs} ms` };
  }
  if (snapshot.checkedAt === null) return { label: CHECKING_TEXT, detail: null };
  return {
    label: "Connected",
    detail: snapshot.latencyMs === null ? null : `${snapshot.latencyMs} ms`,
  };
}

function titleFor(snapshot: ConnectionSnapshot): string {
  const { label } = indicatorTexts(snapshot);
  if (snapshot.state === "offline") {
    return snapshot.lastError
      ? `No connection to the store server: ${snapshot.lastError} The till keeps retrying on its own.`
      : "No connection to the store server. The till keeps retrying on its own.";
  }
  if (label === CHECKING_TEXT) return "Measuring the link to the store server…";
  if (snapshot.state === "slow") return "The store server answers, but slowly. Saves stay open.";
  return snapshot.latencyMs === null
    ? "The store server answered this probe."
    : `The store server answered in ${snapshot.latencyMs} ms.`;
}

const TONE: Record<string, string> = {
  online:
    "bg-accent-soft text-accent border border-accent/20",
  slow: "bg-amber-50 text-amber-700 border border-amber-300 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800",
  checking: "bg-[var(--color-surface-subtle)] text-[var(--color-text-muted)] border border-[var(--color-border)]",
  offline:
    "bg-red-50 text-red-700 border border-red-300 dark:bg-red-950/40 dark:text-red-400 dark:border-red-800",
};

export function toneFor(snapshot: ConnectionSnapshot): string {
  if (snapshot.state !== "online") return snapshot.state;
  return snapshot.checkedAt === null ? "checking" : "online";
}

interface Props {
  store?: ConnectionStore;
}

export function ConnectionIndicator({ store = connectionStore }: Props) {
  const snapshot = useConnectionSnapshot(store);
  const { label, detail } = indicatorTexts(snapshot);
  const tone = toneFor(snapshot);

  return (
    <span
      data-connection-state={snapshot.state}
      data-connection-tone={tone}
      data-latency-ms={snapshot.latencyMs ?? ""}
      title={titleFor(snapshot)}
      className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold shadow-2xs ${TONE[tone]}`}
    >
      {snapshot.state === "offline" ? (
        <WifiOff className="h-3.5 w-3.5 shrink-0 animate-pulse" aria-hidden="true" />
      ) : snapshot.state === "slow" ? (
        <Gauge className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <Wifi className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      )}
      <span className="whitespace-nowrap">{label}</span>
      {detail && <span className="text-[10px] font-mono opacity-75">{detail}</span>}
    </span>
  );
}
