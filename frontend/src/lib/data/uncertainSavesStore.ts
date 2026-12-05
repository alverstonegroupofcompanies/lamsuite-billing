import type { Command, SaveOutcome } from "./types";

/**
 * ONL-010 / T3.7 — the saves that never got a clean answer, kept where the
 * operator can see them. A row holds its command, key and all: retry sends the
 * same key, so the server replays rather than files a second bill.
 */
export interface UncertainSave {
  key: string;
  kind: string;
  reason: string;
  code: string | null;
  status: "needs_attention" | "not_saved";
  createdAt: number;
  command: Command;
}

export type UncertainListener = (rows: UncertainSave[]) => void;

export class UncertainSavesStore {
  private rows = new Map<string, UncertainSave>();
  private listeners = new Set<UncertainListener>();

  /** Only outcomes that are not `saved` belong on this list. */
  record(command: Command, outcome: SaveOutcome, now: number = Date.now()): void {
    if (outcome.status === "saved") {
      this.rows.delete(command.key);
      this.emit();
      return;
    }

    this.rows.set(command.key, {
      key: command.key,
      kind: String(command.kind),
      reason: outcome.reason,
      code: "code" in outcome ? outcome.code : null,
      status: outcome.status,
      createdAt: now,
      command,
    });
    this.emit();
  }

  resolve(key: string): UncertainSave | undefined {
    const row = this.rows.get(key);
    if (row) {
      this.rows.delete(key);
      this.emit();
    }
    return row;
  }

  list(): UncertainSave[] {
    return Array.from(this.rows.values()).sort((a, b) => a.createdAt - b.createdAt);
  }

  get(key: string): UncertainSave | undefined {
    return this.rows.get(key);
  }

  subscribe(listener: UncertainListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  clear(): void {
    this.rows.clear();
    this.emit();
  }

  private emit(): void {
    const rows = this.list();
    for (const listener of this.listeners) listener(rows);
  }
}

export const uncertainSavesStore = new UncertainSavesStore();
