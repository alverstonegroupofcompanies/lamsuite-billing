import { listDrafts, type ServerDraft } from "./serverDrafts";

/**
 * T3.5 — a fresh till boot asks the server for the cart it last autosaved.
 * Recovery is read-only: it restores the cart, it files nothing.
 */
export interface DraftRecoveryDeps {
  list?: () => Promise<ServerDraft[]>;
  now?: () => number;
}

export function isDraftOpen(draft: ServerDraft, now: number): boolean {
  if (draft.status !== "open") return false;
  if (!draft.expiresAt) return true;
  const expires = Date.parse(draft.expiresAt);
  return Number.isNaN(expires) ? true : expires > now;
}

/** The newest open draft of this counter, or null when there is nothing to restore. */
export async function recoverOpenDraft(deps: DraftRecoveryDeps = {}): Promise<ServerDraft | null> {
  const list = deps.list ?? listDrafts;
  const now = deps.now ?? (() => Date.now());

  const drafts = await list();
  const open = drafts.filter((draft) => isDraftOpen(draft, now()));
  if (open.length === 0) return null;

  return open.sort((a, b) => {
    const updatedA = a.updatedAt ? Date.parse(a.updatedAt) : 0;
    const updatedB = b.updatedAt ? Date.parse(b.updatedAt) : 0;
    return updatedB - updatedA;
  })[0];
}
