import type { DraftUpsert, ServerDraft } from "./serverDrafts";
import { saveDraft, DraftVersionConflict } from "./serverDrafts";

/**
 * T3.5 — the cart is written to the server as it is typed, never on the way
 * out of the door. A debounce keeps the wire quiet; the version keeps two
 * autosaves from overwriting each other; an autosave never blocks the keyboard.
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
  save?: (id: string, draft: DraftUpsert) => Promise<ServerDraft>;
  debounceMs?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  now?: () => number;
  onSnapshot?: (snapshot: AutosaveSnapshot) => void;
}

export class DraftAutosave {
  private readonly id: string;
  private readonly save: (id: string, draft: DraftUpsert) => Promise<ServerDraft>;
  private readonly debounceMs: number;
  private readonly scheduleTimer: (fn: () => void, ms: number) => unknown;
  private readonly cancel: (handle: unknown) => void;
  private readonly now: () => number;
  private readonly onSnapshot?: (snapshot: AutosaveSnapshot) => void;

  private pending: DraftUpsert | null = null;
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
    this.save = options.save ?? saveDraft;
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

    this.pending = draft;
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

    const draft = this.pending;
    if (!draft) return;
    this.pending = null;
    this.setState("saving");

    const run = (async () => {
      try {
        const saved = await this.save(this.id, {
          ...draft,
          version: this.version > 0 ? this.version : undefined,
        });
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
        // A failed autosave keeps the cart pending so the next keystroke retries.
        this.pending = this.pending ?? draft;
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
