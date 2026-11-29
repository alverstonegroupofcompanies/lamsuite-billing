/**
 * SYNC-110 / T6.1: the till learns that the server moved without polling every
 * table. One cheap notice call carries the store's sequence; a change is
 * announced once, and the next poll is jittered so N counters never wake together.
 */

export interface Notice {
  epoch: number;
  seq: number;
}

export interface NoticeTimers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export interface NoticeChannelDeps {
  fetchNotice: (since: Notice | null, waitSeconds: number) => Promise<Notice>;
  onNotice: () => void | Promise<void>;
  random?: () => number;
  timers?: NoticeTimers;
}

export interface NoticeChannelOptions {
  /** Base poll spacing; actual spacing is jittered around it. */
  baseMs?: number;
  /** ± fraction of the base that jitter may add or remove. */
  jitter?: number;
  /** 0 = plain polling; > 0 asks the server to hold the call open. */
  longPollSeconds?: number;
}

const DEFAULTS = {
  baseMs: 15_000,
  jitter: 0.25,
  longPollSeconds: 0,
};

export class NoticeChannel {
  private deps: NoticeChannelDeps;
  private options: Required<NoticeChannelOptions>;
  private last: Notice | null = null;
  private inFlight: Promise<boolean> | null = null;
  private handle: unknown = null;
  private started = false;

  constructor(deps: NoticeChannelDeps, options: NoticeChannelOptions = {}) {
    this.deps = deps;
    this.options = { ...DEFAULTS, ...options };
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    void this.tick();
  }

  stop(): void {
    this.started = false;
    const timers = this.timers();
    if (this.handle !== null) {
      timers.clearTimeout(this.handle);
      this.handle = null;
    }
  }

  /**
   * One notice call. Returns whether listeners were told the server moved.
   * Concurrent callers share the same in-flight request.
   */
  pollOnce(): Promise<boolean> {
    if (this.inFlight) return this.inFlight;

    this.inFlight = this.doPoll().finally(() => {
      this.inFlight = null;
    });

    return this.inFlight;
  }

  lastSeen(): Notice | null {
    return this.last;
  }

  nextDelayMs(): number {
    const { baseMs, jitter } = this.options;
    const random = this.deps.random ?? Math.random;
    const offset = (random() * 2 - 1) * jitter;

    return Math.max(250, Math.round(baseMs * (1 + offset)));
  }

  private async doPoll(): Promise<boolean> {
    const notice = await this.deps.fetchNotice(this.last, this.options.longPollSeconds);
    const previous = this.last;
    this.last = { epoch: Number(notice.epoch) || 1, seq: Number(notice.seq) || 0 };

    const moved =
      previous !== null &&
      (this.last.seq !== previous.seq || this.last.epoch !== previous.epoch);

    if (moved) {
      await this.deps.onNotice();
    }

    return moved;
  }

  private async tick(): Promise<void> {
    try {
      await this.pollOnce();
    } catch {
      // A notice poll that fails is not a sync failure; the next tick retries.
    }

    if (!this.started) return;

    // After a long-poll answer the server has just spoken; check again soon.
    const delay = this.options.longPollSeconds > 0 ? 250 : this.nextDelayMs();
    this.handle = this.timers().setTimeout(() => {
      void this.tick();
    }, delay);
  }

  private timers(): NoticeTimers {
    return (
      this.deps.timers ?? {
        setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown,
        clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      }
    );
  }
}