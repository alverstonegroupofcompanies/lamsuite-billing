import type { SyncTrigger } from "./syncOrchestrator";

/**
 * SYNC-110 / T6.2: when the till asks to sync. A window that was away long
 * enough to be stale is refreshed on return; a counter that stays open gets a
 * safety run; a person can always ask. Overlapping asks ride the run in flight.
 */
export interface SyncTriggerDeps {
  run: (trigger: SyncTrigger) => Promise<unknown>;
  now?: () => number;
}

export interface SyncTriggerOptions {
  /** A tab hidden at least this long is stale when it comes back. */
  idleMs?: number;
  /** Longest a running counter waits between syncs with no other trigger. */
  safetyMs?: number;
}

const DEFAULTS = { idleMs: 60_000, safetyMs: 300_000 };

export class SyncTriggers {
  private deps: SyncTriggerDeps;
  private options: Required<SyncTriggerOptions>;
  private hiddenSince: number | null = null;
  private lastRunAt: number | null = null;
  private running: Promise<unknown> | null = null;

  constructor(deps: SyncTriggerDeps, options: SyncTriggerOptions = {}) {
    this.deps = deps;
    this.options = { ...DEFAULTS, ...options };
  }

  /** Window went away or came back. */
  visibility(visible: boolean): Promise<unknown> | null {
    const now = this.now();

    if (!visible) {
      this.hiddenSince = now;
      return null;
    }

    const hiddenFor = this.hiddenSince === null ? 0 : now - this.hiddenSince;
    this.hiddenSince = null;

    if (hiddenFor >= this.options.idleMs) {
      return this.fire("focus");
    }

    return this.running;
  }

  online(): Promise<unknown> {
    return this.fire("online");
  }

  /** Safety interval tick; silent until the interval has actually elapsed. */
  tick(): Promise<unknown> | null {
    if (this.lastRunAt !== null && this.now() - this.lastRunAt < this.options.safetyMs) {
      return this.running;
    }

    return this.fire("interval");
  }

  syncNow(): Promise<unknown> {
    return this.fire("manual");
  }

  isRunning(): boolean {
    return this.running !== null;
  }

  private fire(trigger: SyncTrigger): Promise<unknown> {
    if (this.running) {
      return this.running;
    }

    this.lastRunAt = this.now();
    this.running = Promise.resolve()
      .then(() => this.deps.run(trigger))
      .finally(() => {
        this.running = null;
      });

    return this.running;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}