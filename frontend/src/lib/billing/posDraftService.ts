import { DraftAutosave, type AutosaveSnapshot } from "../data/draftAutosave";
import { recoverOpenDraft } from "../data/draftRecovery";
import {
  discardDraft,
  listDrafts,
  newDraftId,
  saveDraft,
  type DraftDeps,
  type ServerDraft,
} from "../data/serverDrafts";
import { posCartService } from "./posCartService";

/**
 * T3.2 (ONL-003) — the cart the cashier is typing is the store's record.
 *
 * The POS page calls `onCartChange` from the one place every cart mutation ends
 * at, so an autosave cannot be forgotten by a new button; `restore` runs at boot
 * and puts back whatever the store last saw. A cart that carries a document number
 * is never filed: a draft holds no number, and resurrecting half an edit as a fresh
 * bill would be a duplicate the shop has to cancel.
 *
 * Nothing here throws at the screen. A till that cannot reach its store keeps the
 * cart on screen and says so through the snapshot; a discard that never landed
 * leaves a draft the store throws away after seven days.
 */

export interface PosDraftDeps extends DraftDeps {
  debounceMs?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  now?: () => number;
  list?: () => Promise<ServerDraft[]>;
}

class PosDraftService {
  private autosave: DraftAutosave | null = null;
  private draftId: string | null = null;
  private recovered: ServerDraft | null = null;
  private numbered = false;
  private listeners = new Set<(snapshot: AutosaveSnapshot) => void>();

  getOpenDraftId(): string | null {
    return this.draftId;
  }

  snapshot(): AutosaveSnapshot | null {
    return this.autosave?.getSnapshot() ?? null;
  }

  subscribe(listener: (snapshot: AutosaveSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Boot: ask the store for the cart it kept. A till that already has lines — a
   * recall or an edit loaded first — is not overwritten by an older autosave.
   */
  async restore(deps: PosDraftDeps = {}): Promise<ServerDraft | null> {
    this.numbered = false;
    const found = await recoverOpenDraft({
      list: deps.list ?? (() => listDrafts(deps)),
      now: deps.now,
    }).catch(() => null);

    if (!found || posCartService.hasUnsavedItems()) return null;

    const applied = await posCartService
      .applyDraftSnapshot(found.cartPayload)
      .then(() => true)
      .catch(() => false);
    if (!applied) return null;

    this.draftId = found.id;
    this.recovered = found;
    return found;
  }

  /** Every cart change ends here; typing never waits on the wire. */
  onCartChange(deps: PosDraftDeps = {}): void {
    const cartPayload = posCartService.getDraftSnapshot();
    const lines = Array.isArray(cartPayload.lines) ? (cartPayload.lines as unknown[]) : [];
    if (lines.length === 0) {
      // A blank till is the operator's own again, and there is nothing to keep.
      this.numbered = false;
      void this.discardOpen(deps);
      return;
    }

    if (this.numbered) return;

    const customer = posCartService.getCustomer();
    this.ensureAutosave(deps).schedule({
      cartPayload,
      itemsCount: lines.length,
      grandTotal: posCartService.getTotals().grand_total,
      customerName: customer.customerName || null,
      salespersonName: posCartService.getSalesperson().name || null,
    });
  }

  /** A timed autosave the screen needs finished before it moves on. */
  async flush(): Promise<void> {
    await this.autosave?.flush();
  }

  /**
   * The screen loaded a document's cart — an invoice being edited, a quotation or a
   * sales order being billed. It carries a number, so it is never filed as a draft,
   * and the draft that was on the till before it is thrown away.
   */
  numberedCartLoaded(deps: PosDraftDeps = {}): void {
    this.numbered = true;
    void this.discardOpen(deps);
  }

  async discardOpen(deps: PosDraftDeps = {}): Promise<void> {
    const id = this.draftId;
    this.autosave?.dispose();
    this.autosave = null;
    this.recovered = null;
    this.draftId = null;
    if (!id) return;

    await discardDraft(id, deps).catch(() => null);
  }

  /** Leaves the module ready for the next terminal: no cart, no draft, no timer. */
  reset(): void {
    this.autosave?.dispose();
    this.autosave = null;
    this.draftId = null;
    this.recovered = null;
    this.numbered = false;
  }

  private ensureAutosave(deps: PosDraftDeps): DraftAutosave {
    if (this.autosave) return this.autosave;

    const id = this.draftId ?? newDraftId();
    this.draftId = id;
    const initialVersion = this.recovered?.version ?? 0;
    this.recovered = null;

    this.autosave = new DraftAutosave({
      id,
      initialVersion,
      debounceMs: deps.debounceMs,
      schedule: deps.schedule,
      cancel: deps.cancel,
      now: deps.now,
      save: (draftId, draft, key) => saveDraft(draftId, draft, { ...deps, key }),
      onSnapshot: (snapshot) => {
        for (const listener of [...this.listeners]) listener(snapshot);
      },
    });

    return this.autosave;
  }
}

export const posDraftService = new PosDraftService();
