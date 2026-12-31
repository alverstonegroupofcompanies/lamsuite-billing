import { Gauge, Wifi, WifiOff } from "lucide-react";
import { connectionStore, type ConnectionSnapshot, type ConnectionStore } from "../lib/data/connectionStore";
import { useConnectionSnapshot } from "../lib/data/useConnection";

/**
 * ONL-002 — the header's answer to "is the store server there?", from the
 * shell's probe and nothing else: the store's own default is "online" before
 * the first probe answers, so the chip reports that it is checking instead.
 */

export const CHECKING_TEXT = "Checking link…";

export function indicatorTexts(snapshot: ConnectionSnapshot): { label: string; detail: string | null } {
  if (snapshot.state === "offline") return { label: "No connection", detail: null };
  if (snapshot.state === "slow") {
    return { label: "Slow link", detail: snapshot.latencyMs === null ? null : `${snapshot.latencyMs} ms` };
  }
  // ONL-002: the indicator may only repeat a measurement, and there is none yet.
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

// Status by icon and word, never colour alone. Green/amber/red are status-only.
const TONE: Record<string, string> = {
  online: "text-ok",
  slow: "border border-warn-line bg-warn-bg text-warn",
  checking: "text-ink-3",
  offline: "border border-danger-line bg-danger-bg text-danger",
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
      className={`flex h-7 items-center gap-1.5 rounded px-2 text-sm font-medium ${TONE[tone]}`}
    >
      {snapshot.state === "offline" ? (
        <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
      ) : snapshot.state === "slow" ? (
        <Gauge className="h-4 w-4 shrink-0" aria-hidden="true" />
      ) : (
        <Wifi className="h-4 w-4 shrink-0" aria-hidden="true" />
      )}
      <span className={`whitespace-nowrap ${tone === "online" ? "compact-hide " : ""}${tone === "offline" ? "text-danger" : tone === "slow" ? "text-warn" : "text-ink-2"}`}>{label}</span>
      {detail && <span className="hidden text-xs tabular text-ink-3 2xl:inline">{detail}</span>}
    </span>
  );
}
