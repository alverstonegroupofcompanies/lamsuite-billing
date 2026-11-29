/**
 * SYNC-110 / T6.3: what the counter's badge is allowed to claim. "Synced" is
 * earned: nothing waiting, nothing running, nothing failed, and the last pull
 * is inside the freshness window. Otherwise the badge says what is wrong.
 */
export type SyncIndicatorState = "offline" | "syncing" | "waiting" | "stale" | "synced";

export interface TypeSyncResult {
  type: string;
  lastPulledAt: number;
  error?: string;
}

export interface SyncStatusSnapshot {
  state: SyncIndicatorState;
  label: string;
  ageMs: number | null;
  unsent: number;
  isProcessing: boolean;
  lastRunAt: number | null;
  lastError: string | null;
  types: Record<string, TypeSyncResult>;
}

export interface SyncStatusOptions {
  /** A pull older than this is stale even if nothing is queued. */
  staleAfterMs?: number;
}

const LABELS: Record<SyncIndicatorState, string> = {
  offline: "Offline",
  syncing: "Syncing…",
  waiting: "Waiting to send",
  stale: "Out of date",
  synced: "Synced",
};

export class SyncStatusStore {
  private types: Record<string, TypeSyncResult> = {};
  private lastRunAt: number | null = null;
  private lastError: string | null = null;
  private unsent = 0;
  private isProcessing = false;
  private online = true;
  private listeners = new Set<(snapshot: SyncStatusSnapshot) => void>();

  constructor(private options: SyncStatusOptions = {}) {}

  pulled(types: string[], now: number = Date.now()): void {
    for (const type of types) {
      this.types[type] = { type, lastPulledAt: now };
    }
    this.lastRunAt = now;
    this.lastError = null;
    this.emit();
  }

  failed(phase: string, error: string, now: number = Date.now()): void {
    this.lastRunAt = now;
    this.lastError = `${phase}: ${error}`;
    this.emit();
  }

  queue(unsent: number, isProcessing: boolean): void {
    this.unsent = Math.max(0, unsent);
    this.isProcessing = isProcessing;
    this.emit();
  }

  network(online: boolean): void {
    this.online = online;
    this.emit();
  }

  snapshot(now: number = Date.now()): SyncStatusSnapshot {
    const pulls = Object.values(this.types);
    const newest = pulls.reduce<number | null>(
      (max, entry) => (max === null || entry.lastPulledAt > max ? entry.lastPulledAt : max),
      null
    );
    const ageMs = newest === null ? null : Math.max(0, now - newest);
    const staleAfter = this.options.staleAfterMs ?? 120_000;

    let state: SyncIndicatorState;
    if (!this.online) state = "offline";
    else if (this.lastError !== null) state = "stale";
    else if (this.isProcessing) state = "syncing";
    else if (this.unsent > 0) state = "waiting";
    else if (ageMs === null || ageMs > staleAfter) state = "stale";
    else state = "synced";

    return {
      state,
      label: LABELS[state],
      ageMs,
      unsent: this.unsent,
      isProcessing: this.isProcessing,
      lastRunAt: this.lastRunAt,
      lastError: this.lastError,
      types: { ...this.types },
    };
  }

  subscribe(listener: (snapshot: SyncStatusSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}

export const syncStatusStore = new SyncStatusStore();