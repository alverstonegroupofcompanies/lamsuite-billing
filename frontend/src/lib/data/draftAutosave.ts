import type { DraftUpsert, ServerDraft } from "./serverDrafts";
import { saveDraft, DraftVersionConflict } from "./serverDrafts";
import { newCommandKey } from "./commands";

/**
 * T3.5 — the cart is written to the server as it is typed, never on the way
 * out of the door. A debounce keeps the wire quiet; the version keeps two
 * autosaves from overwriting each other; an autosave never blocks the keyboard.
 *
 * T3.2 (ONL-004): one cart state is one command, so it keeps one id. A save whose
 * answer was lost is retried under that id and the store answers what it already
 * did, rather than spending another version on a cart that never changed.
 */

export const DRAFT_DEBOUNCE_MS = 2000;

export type AutosaveState = "idle" | "pending" | "saving" | "saved" | "error" | "conflict";

export interface AutosaveSnapshot {
  state: AutosaveState;
  version: number;
  lastSavedAt: number | null;
  error: string | null;
  /** The newer cart the server returned when this autosave lost the race. */
  conflictCart: Record<string, unknown> | null;
}

export interface DraftAutosaveOptions {
  id: string;
  save?: (id: string, draft: DraftUpsert, key: string) => Promise<ServerDraft>;
  /** The version a draft restored from the store is at, so the first save is not stale. */
  initialVersion?: number;
  newKey?: () => string;
  debounceMs?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  now?: () => number;
  onSnapshot?: (snapshot: AutosaveSnapshot) => void;
}

export class DraftAutosave {
  private readonly id: string;
  private readonly save: (id: string, draft: DraftUpsert, key: string) => Promise<ServerDraft>;
  private readonly newKey: () => string;
  private readonly debounceMs: number;
  private readonly scheduleTimer: (fn: () => void, ms: number) => unknown;
  private readonly cancel: (handle: unknown) => void;
  private readonly now: () => number;
  private readonly onSnapshot?: (snapshot: AutosaveSnapshot) => void;

  private pending: { draft: DraftUpsert; key: string } | null = null;
  private handle: unknown = null;
  private version = 0;
  private saving: Promise<void> | null = null;
  private snapshot: AutosaveSnapshot = {
    state: "idle",
    version: 0,
    lastSavedAt: null,
    error: null,
    conflictCart: null,
  };

  constructor(options: DraftAutosaveOptions) {
    this.id = options.id;
    this.save = options.save ?? ((id, draft, key) => saveDraft(id, draft, { key }));
    this.newKey = options.newKey ?? newCommandKey;
    this.version = Math.max(0, Math.floor(options.initialVersion ?? 0));
    this.debounceMs = options.debounceMs ?? DRAFT_DEBOUNCE_MS;
    this.scheduleTimer =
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
    this.now = options.now ?? (() => Date.now());
    this.onSnapshot = options.onSnapshot;
  }

  getSnapshot(): AutosaveSnapshot {
    return { ...this.snapshot };
  }

  /** Typing calls this; it must never throw or await. */
  schedule(draft: DraftUpsert): void {
    if (this.snapshot.state === "conflict") {
      // The operator is being shown the newer cart; a blind autosave would
      // overwrite it. They must choose, then scheduling resumes.
      return;
    }

    // A new cart state is a new command, so it is filed under a new id.
    this.pending = { draft, key: this.newKey() };
    this.setState("pending");
    this.clearTimer();
    this.handle = this.scheduleTimer(() => {
      this.handle = null;
      void this.flush();
    }, this.debounceMs);
  }

  async flush(): Promise<void> {
    this.clearTimer();

    if (this.saving) {
      await this.saving;
      if (this.pending) await this.flush();
      return;
    }

    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    this.setState("saving");

    const run = (async () => {
      try {
        const saved = await this.save(
          this.id,
          { ...pending.draft, version: this.version > 0 ? this.version : undefined },
          pending.key
        );
        this.version = saved.version;
        this.setState("saved", { lastSavedAt: this.now(), error: null });
      } catch (error) {
        if (error instanceof DraftVersionConflict) {
          this.version = error.current.version;
          this.setState("conflict", {
            error: error.message,
            conflictCart: error.current.cartPayload,
          });
          return;
        }
        // A failed autosave keeps the cart pending, under the id it was sent with,
        // so the next keystroke retries the same command rather than filing it twice.
        this.pending = this.pending ?? pending;
        this.setState("error", { error: (error as Error)?.message ?? "Autosave failed." });
      }
    })();

    this.saving = run;
    try {
      await run;
    } finally {
      if (this.saving === run) this.saving = null;
    }

    if (this.pending && this.snapshot.state === "saved") {
      await this.flush();
    }
  }

  /** After showing the conflict, the operator chose the server's copy. */
  acceptConflict(): void {
    if (this.snapshot.state !== "conflict") return;
    this.setState("idle", { conflictCart: null, error: null });
  }

  dispose(): void {
    this.clearTimer();
    this.pending = null;
  }

  private setState(state: AutosaveState, patch: Partial<AutosaveSnapshot> = {}): void {
    this.snapshot = { ...this.snapshot, state, version: this.version, ...patch };
    this.onSnapshot?.(this.getSnapshot());
  }

  private clearTimer(): void {
    if (this.handle !== null) {
      this.cancel(this.handle);
      this.handle = null;
    }
  }
}
