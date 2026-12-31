import { storeToday } from "../dateTimeUtils";
import { discardDraft, listDrafts, loadDraft, saveDraft, type ServerDraft } from "../data/serverDrafts";
import type { PurchaseDocumentInput } from "./purchaseService";

export interface PurchaseDraftItem {
  id: string;
  title: string;
  supplier_id?: string;
  supplier_name?: string;
  supplier_invoice_no?: string;
  item_count: number;
  total_estimate: number;
  payload: PurchaseDocumentInput;
  updated_at: number;
}

const KIND = "purchase_bill";

const EMPTY_DOCUMENT = (): PurchaseDocumentInput => ({
  purchase_number: "",
  supplier_id: "",
  supplier_name: "",
  supplier_invoice_no: "",
  purchase_date: storeToday(),
  lines: [],
});

/**
 * ONL-003 / T3.4 — a held purchase bill lives on the store under a temporary id.
 *
 * It carries no document number, is never reported, and is thrown away or replaced without
 * ceremony. Keeping it here in the till's own table meant a replaced machine lost every held
 * bill and two counters in one store each held a different pile; the store's draft door is the
 * book now, and the counter that held the bill is the one F9 asks as.
 */
export class PurchaseDraftService {
  async saveDraft(draft: {
    id?: string;
    title?: string;
    document: PurchaseDocumentInput;
  }): Promise<{ success: boolean; draftId: string }> {
    const draftId =
      draft.id || `draft_pur_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;

    const title =
      draft.title ||
      `${draft.document.supplier_name || "Untitled Supplier"} (${draft.document.lines.length} items) - ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;

    let estTotal = 0;
    for (const line of draft.document.lines) {
      const units = (line.pack_qty || line.qty || 0) * (line.units_per_pack || 1);
      estTotal += units * (line.purchase_rate || 0);
    }

    await saveDraft(draftId, {
      kind: KIND,
      cartPayload: { title, document: draft.document },
      itemsCount: draft.document.lines.length,
      grandTotal: Math.round(estTotal * 100) / 100,
      customerName: draft.document.supplier_name || null,
    });

    return { success: true, draftId };
  }

  async getAllDrafts(): Promise<PurchaseDraftItem[]> {
    const drafts = await listDrafts();

    return drafts
      .filter((draft) => draft.kind === KIND)
      .map((draft) => this.toItem(draft))
      .sort((a, b) => b.updated_at - a.updated_at);
  }

  async getDraftById(id: string): Promise<PurchaseDraftItem | null> {
    const draft = await loadDraft(id);
    return draft.kind === KIND ? this.toItem(draft) : null;
  }

  async deleteDraft(id: string): Promise<boolean> {
    await discardDraft(id);
    return true;
  }

  private toItem(draft: ServerDraft): PurchaseDraftItem {
    const cart = (draft.cartPayload || {}) as { title?: string; document?: PurchaseDocumentInput };
    const payload = cart.document ?? EMPTY_DOCUMENT();

    return {
      id: draft.id,
      title: cart.title || "Untitled Draft",
      supplier_id: payload.supplier_id,
      supplier_name: payload.supplier_name,
      supplier_invoice_no: payload.supplier_invoice_no,
      item_count: draft.itemsCount || payload.lines?.length || 0,
      total_estimate: draft.grandTotal || 0,
      payload,
      updated_at: draft.updatedAt ? Date.parse(draft.updatedAt) || Date.now() : Date.now(),
    };
  }
}

export const purchaseDraftService = new PurchaseDraftService();
