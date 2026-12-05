import type { ConnectionState, ServerHealth } from "./serverHealth";

/**
 * ONL-002 — one answer to "is the server reachable?" for the whole till.
 *
 * Three states, and only one of them stops a save: `slow` means answers are
 * taking long, which is worth saying out loud, but it does not mean the bill
 * cannot be filed. `offline` blocks server actions — and nothing else. Typing,
 * quantities and the cart stay live because they were never the server's.
 */

export interface ConnectionSnapshot {
  state: ConnectionState;
  /** Last measured round trip, in ms; null before the first answer. */
  latencyMs: number | null;
  lastOnlineAt: number | null;
  lastError: string | null;
  checkedAt: number | null;
}

export const OFFLINE_BANNER_TEXT = "No connection. Your bill is kept on screen. Reconnecting…";
export const SLOW_BANNER_TEXT = "The store server is slow. Saving may pause; your bill stays on screen.";

export type ConnectionListener = (snapshot: ConnectionSnapshot) => void;

export class ConnectionStore {
  private snapshot: ConnectionSnapshot = {
    state: "online",
    latencyMs: null,
    lastOnlineAt: null,
    lastError: null,
    checkedAt: null,
  };

  private listeners = new Set<ConnectionListener>();

  get(): ConnectionSnapshot {
    return { ...this.snapshot };
  }

  report(health: ServerHealth, now: number = Date.now()): void {
    this.snapshot = {
      state: health.state,
      latencyMs: health.latencyMs,
      lastOnlineAt: health.state === "offline" ? this.snapshot.lastOnlineAt : now,
      lastError: health.error,
      checkedAt: health.checkedAt,
    };
    this.emit();
  }

  /** A probe is in flight; the last known state stands until it answers. */
  connected(latencyMs: number | null, now: number = Date.now()): void {
    this.report({ state: "online", latencyMs, checkedAt: now, error: null }, now);
  }

  disconnected(reason: string | null, now: number = Date.now()): void {
    this.report({ state: "offline", latencyMs: null, checkedAt: now, error: reason }, now);
  }

  /** Only an absent server blocks a server action; a slow one does not. */
  serverActionsBlocked(): boolean {
    return this.snapshot.state === "offline";
  }

  subscribe(listener: ConnectionListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  reset(): void {
    this.snapshot = {
      state: "online",
      latencyMs: null,
      lastOnlineAt: null,
      lastError: null,
      checkedAt: null,
    };
    this.emit();
  }

  private emit(): void {
    const snapshot = this.get();
    for (const listener of this.listeners) listener(snapshot);
  }
}

export const connectionStore = new ConnectionStore();
