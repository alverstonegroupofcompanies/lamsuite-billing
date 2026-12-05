import type { ServerHealth } from "./serverHealth";
import { ConnectionStore, connectionStore } from "./connectionStore";

/**
 * T3.4 — a fleet of counters must not hammer a dead server together, and must
 * not give up on it either. Retries back off 1 s → 30 s with jitter; the first
 * success resumes billing and resets the ladder.
 */

export const RETRY_BASE_MS = 1000;
export const RETRY_MAX_MS = 30000;
export const RETRY_JITTER = 0.2;

export function connectionRetryDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempt), RETRY_MAX_MS);
  const offset = (random() * 2 - 1) * RETRY_JITTER;
  return Math.round(Math.min(RETRY_MAX_MS, Math.max(250, base * (1 + offset))));
}

type Schedule = (fn: () => void, ms: number) => unknown;
type Cancel = (handle: unknown) => void;

export interface ConnectionMonitorOptions {
  probe: () => Promise<ServerHealth>;
  store?: ConnectionStore;
  schedule?: Schedule;
  cancel?: Cancel;
  random?: () => number;
  /** How often a healthy link is re-measured. */
  healthyIntervalMs?: number;
}

export class ConnectionMonitor {
  private readonly probe: () => Promise<ServerHealth>;
  private readonly store: ConnectionStore;
  private readonly schedule: Schedule;
  private readonly cancel: Cancel;
  private readonly random: () => number;
  private readonly healthyIntervalMs: number;

  private attempt = 0;
  private handle: unknown = null;
  private stopped = true;
  private running: Promise<ServerHealth | null> | null = null;

  constructor(options: ConnectionMonitorOptions) {
    this.probe = options.probe;
    this.store = options.store ?? connectionStore;
    this.schedule =
      options.schedule ??
      ((fn, ms) => {
        const timer = setTimeout(fn, ms);
        return timer;
      });
    this.cancel =
      options.cancel ??
      ((handle) => {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      });
    this.random = options.random ?? Math.random;
    this.healthyIntervalMs = options.healthyIntervalMs ?? 15000;
  }

  start(): void {
    this.stopped = false;
    this.clearTimer();
    void this.checkNow();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimer();
  }

  /** One probe at a time: a heartbeat cannot stack behind itself. */
  checkNow(): Promise<ServerHealth | null> {
    if (this.running) return this.running;

    this.running = (async () => {
      let health: ServerHealth;
      try {
        health = await this.probe();
      } catch (error) {
        health = {
          state: "offline",
          latencyMs: null,
          checkedAt: Date.now(),
          error: (error as Error)?.message ?? "The server could not be reached.",
        };
      } finally {
        this.running = null;
      }

      this.store.report(health);

      if (health.state === "offline") {
        const delay = connectionRetryDelay(this.attempt, this.random);
        this.attempt += 1;
        this.planNext(delay);
      } else {
        this.attempt = 0;
        this.planNext(this.healthyIntervalMs);
      }

      return health;
    })();

    return this.running;
  }

  private planNext(delayMs: number): void {
    if (this.stopped) return;
    this.clearTimer();
    this.handle = this.schedule(() => {
      this.handle = null;
      void this.checkNow();
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.handle !== null) {
      this.cancel(this.handle);
      this.handle = null;
    }
  }
}
