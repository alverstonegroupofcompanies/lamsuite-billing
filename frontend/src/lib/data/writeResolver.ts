import { saveDocument, fetchWriteStatus } from "./serverDocuments";
import { ServerRefusal, TransportError } from "./transport";
import type { Command, SaveOutcome, ServerDocument, WriteResolution } from "./types";

/**
 * R3 / ONL-004 — the till's write state machine.
 *
 *   idle → sending → saved
 *            │  ╰─ timeout / drop ─→ resolving → saved | not_saved | needs_attention
 *
 * Two rules the machine exists to enforce:
 *  1. A transport failure is never followed by the same POST again. It is
 *     followed by a question — "what became of key K?" — because the first
 *     write may have committed.
 *  2. A second operator action while the first is still being saved is refused,
 *     not queued behind it. One cart, one save.
 */

export const POLL_SCHEDULE_MS = [500, 1000, 2000, 4000, 8000] as const;
export const RESOLVE_DEADLINE_MS = 60000;

export type WritePhase = "idle" | "sending" | "resolving" | "saved" | "not_saved" | "needs_attention";

export class SaveInProgressError extends Error {
  constructor() {
    super("saving…");
    this.name = "SaveInProgressError";
  }
}

export interface WriteResolverDeps {
  send?: (command: Command) => Promise<ServerDocument>;
  status?: (key: string) => Promise<WriteResolution>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  deadlineMs?: number;
  onPhase?: (phase: WritePhase) => void;
}

function delayAt(attempt: number): number {
  const index = Math.min(attempt, POLL_SCHEDULE_MS.length - 1);
  return POLL_SCHEDULE_MS[index];
}

export class WriteResolver {
  private busy = false;

  isBusy(): boolean {
    return this.busy;
  }

  async run(command: Command, deps: WriteResolverDeps = {}): Promise<SaveOutcome> {
    if (this.busy) throw new SaveInProgressError();

    this.busy = true;
    try {
      return await this.resolve(command, deps);
    } finally {
      this.busy = false;
    }
  }

  private async resolve(command: Command, deps: WriteResolverDeps): Promise<SaveOutcome> {
    const send = deps.send ?? ((c: Command) => saveDocument(c));
    const status = deps.status ?? ((key: string) => fetchWriteStatus(key));
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const now = deps.now ?? (() => Date.now());
    const deadlineMs = deps.deadlineMs ?? RESOLVE_DEADLINE_MS;
    const phase = (next: WritePhase) => deps.onPhase?.(next);

    phase("sending");
    let lastDocument: ServerDocument | null = null;

    try {
      lastDocument = await send(command);
      phase("saved");
      return { status: "saved", document: lastDocument };
    } catch (error) {
      if (error instanceof ServerRefusal) {
        // The server answered no. The same body under the same key replays
        // the same refusal; retrying it here would only waste the operator's time.
        phase("not_saved");
        return { status: "not_saved", reason: error.message, code: error.code, body: error.body };
      }

      if (!(error instanceof TransportError)) {
        throw error;
      }
      // No answer arrived: the write is uncertain, not failed.
    }

    phase("resolving");
    const startedAt = now();
    let attempt = 0;
    let sendRetried = false;

    while (true) {
      const elapsed = now() - startedAt;
      if (elapsed >= deadlineMs) {
        phase("needs_attention");
        return {
          status: "needs_attention",
          reason: "The server never said whether the save went through.",
          key: command.key,
        };
      }

      const delay = delayAt(attempt);
      const remaining = deadlineMs - elapsed;
      await sleep(Math.min(delay, remaining));
      attempt += 1;

      if (now() - startedAt >= deadlineMs) {
        phase("needs_attention");
        return {
          status: "needs_attention",
          reason: "The server never said whether the save went through.",
          key: command.key,
        };
      }

      let resolution: WriteResolution;
      try {
        resolution = await status(command.key);
      } catch (statusError) {
        if (statusError instanceof TransportError) {
          // The link dropped again mid-question; ask once more within the deadline.
          continue;
        }
        throw statusError;
      }

      if (resolution.status === "saved") {
        if (!resolution.document) {
          // "Saved" without naming what was saved is not something the screen
          // can render or receipt; do not invent a number for it.
          phase("needs_attention");
          return {
            status: "needs_attention",
            reason: "The server reported a save but did not name the document.",
            key: command.key,
          };
        }
        phase("saved");
        return { status: "saved", document: resolution.document };
      }

      if (resolution.status === "not_saved") {
        if (sendRetried) {
          phase("not_saved");
          return {
            status: "not_saved",
            reason: resolution.reason ?? "The server refused the save.",
            code: resolution.code ?? null,
          };
        }

        // The first attempt never landed. The identical key and body may now
        // be sent again — the ledger will replay, not double-file.
        sendRetried = true;
        phase("sending");
        try {
          lastDocument = await send(command);
          phase("saved");
          return { status: "saved", document: lastDocument };
        } catch (retryError) {
          if (retryError instanceof ServerRefusal) {
            phase("not_saved");
            return { status: "not_saved", reason: retryError.message, code: retryError.code, body: retryError.body };
          }
          if (!(retryError instanceof TransportError)) throw retryError;
          phase("resolving");
          continue;
        }
      }

      // in_progress: ask again after the next interval, until the deadline.
    }
  }
}

export const writeResolver = new WriteResolver();
