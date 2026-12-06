import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { listStorePurchases, readStorePurchase } from "../data/serverPurchases";
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";
import { serverTimeToEpoch } from "../dateTimeUtils";
import type { SaveOutcome, ServerDocument } from "../data/types";

export type PurchaseReturnReason = "expired" | "damaged" | "near_expiry" | "wrong_supply" | "excess" | "other";
export type PurchaseReturnSettlement = "credit_adjust" | "refund";

export interface PurchaseReturnLineInput {
  product_id: string;
  product_name: string;
  hsn_code?: string;
  batch_id: string;
  batch_no: string;
  expiry_date?: string;
  purchased_qty: number;
  return_qty: number;
  purchase_rate: number;
  gst_percent: number;
  reason: PurchaseReturnReason;
}

export interface PurchaseReturnItem extends PurchaseReturnLineInput {
  id: string;
  return_id: string;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  cess_amount?: number;
  total_amount: number;
}

export interface PurchaseReturnInput {
  original_purchase_id?: string;
  original_purchase_number?: string;
  supplier_id: string;
  supplier_name: string;
  supplier_gstin?: string;
  supplier_invoice_no?: string;
  lines: PurchaseReturnLineInput[];
  settlement_type: PurchaseReturnSettlement;
  refund_mode?: "Cash" | "Bank Transfer" | "UPI";
  notes?: string;
}

export interface PurchaseReturnRecord {
  id: string;
  server_id?: string;
  return_number: string;
  return_date: string;
  return_time: string;
  original_purchase_id?: string;
  original_purchase_number?: string;
  supplier_id: string;
  supplier_name: string;
  supplier_gstin?: string;
  supplier_invoice_no?: string;
  lines: PurchaseReturnItem[];
  subtotal: number;
  tax_total: number;
  cgst_total: number;
  sgst_total: number;
  igst_total: number;
  cess_total?: number;
  round_off: number;
  grand_total: number;
  settlement_type: PurchaseReturnSettlement;
  refund_mode?: string;
  status: "completed" | "draft" | "cancelled";
  cancellation_reason?: string;
  cancelled_at?: number;
  notes?: string;
  created_at: number;
  updated_at: number;
}

/** An inward bill a debit note can be raised against, from this till or from the server. */
export interface PurchaseBillForReturn {
  id: string;
  purchase_number: string;
  supplier_id?: string;
  supplier_name: string;
  supplier_gstin?: string;
  supplier_invoice_no?: string;
  purchase_date: string;
  grand_total?: number;
  subtotal?: number;
  tax_total?: number;
  lines?: any[];
}

export interface PurchaseReturnFilter {
  searchQuery?: string;
  startDate?: string;
  endDate?: string;
  status?: string;
  supplierId?: string;
}

export class PurchaseReturnService {
  /**
   * Process and save a Purchase Return (Debit Note)
   */
  async createPurchaseReturn(input: PurchaseReturnInput): Promise<{
    success: boolean;
    returnId: string;
    returnNumber: string;
    grandTotal: number;
    /** Whether the server has actually taken the debit note yet (PUR-07). */
    syncState?: "synced" | "pending";
    syncMessage?: string;
  }> {
    if (!input.lines || input.lines.length === 0) {
      throw new Error("Cannot create purchase return without any items");
    }
    for (const line of input.lines) {
      if (!line.return_qty || line.return_qty <= 0) {
        throw new Error(`Return quantity for ${line.product_name} must be greater than 0`);
      }
    }

    // ONL-001: the server files the debit note — its number, the units off the shelf, the
    // charge credit the bill's own posting allows, and the supplier's balance. Its stock
    // check is the authority; a till that no longer keeps a parallel shelf cannot answer
    // that question for it.
    const returnId = `pr_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
    const against = await this.resolveOriginalBill(input);
    const payload = {
      external_id: returnId,
      original_purchase_id: against.id,
      original_purchase_number: against.number,
      supplier_id: input.supplier_id,
      supplier_name: input.supplier_name,
      supplier_gstin: input.supplier_gstin,
      supplier_invoice_no: input.supplier_invoice_no,
      settlement_type: input.settlement_type,
      refund_mode: input.refund_mode,
      notes: input.notes,
      items: input.lines.map((line) => ({
        product_id: line.product_id,
        product_name: line.product_name,
        hsn_code: line.hsn_code,
        batch_no: line.batch_no,
        expiry_date: line.expiry_date,
        qty: line.return_qty,
        loose_qty: 0,
        units_per_pack: 1,
        purchase_rate: line.purchase_rate,
        gst_percent: line.gst_percent,
      })),
    };

    const document = await this.runReturnCommand("return.purchase", returnId, payload);
    const record = this.asReturnRecord(document, returnId, input);

    return {
      success: true,
      returnId,
      returnNumber: record.return_number,
      grandTotal: record.grand_total,
      syncState: "synced",
    };
  }

  /**
   * The bill the store will find, read from the store: its row id and the number it filed the bill
   * under. A bill this machine never saw is still returnable, so nothing here falls back to a local
   * copy — and a bill the store does not have is the store's to refuse.
   */
  private async resolveOriginalBill(
    input: PurchaseReturnInput
  ): Promise<{ id?: string | number; number?: string }> {
    const named = input.original_purchase_id;
    if (!named) return { number: input.original_purchase_number };

    const stored = await readStorePurchase(named);
    if (!stored) return { id: named, number: input.original_purchase_number };

    return {
      id: stored.id ?? named,
      number: String(stored.document_number ?? stored.invoice_number ?? input.original_purchase_number ?? ""),
    };
  }

  private async runReturnCommand(
    kind: "return.purchase" | "return.cancel",
    key: string,
    payload: Record<string, unknown>,
  ): Promise<ServerDocument> {
    let outcome: SaveOutcome;
    try {
      outcome = await writeResolver.run({ key, kind, payload });
    } catch (error) {
      if (error instanceof SaveInProgressError) {
        throw new Error("A debit note is already being saved. Wait for the server's answer.");
      }
      throw error;
    }

    if (outcome.status === "saved") return outcome.document;

    if (outcome.status === "not_saved") {
      const rule = parseBusinessRuleError(outcome.body ?? null);
      throw new Error(
        rule ? formatBusinessRuleError(rule) : (outcome.reason || "The server refused the debit note.")
      );
    }

    uncertainSavesStore.record({ key, kind, payload }, outcome);
    throw new Error(
      "The server never confirmed this debit note. Do not post it again — retry it from Failed saves."
    );
  }

  /**
   * The note the store just filed, in the shape the screen and the print use. The store's row is the
   * authority for its number, party and money; only the settlement the cashier chose — which the
   * store keeps on its ledger, not on the note — comes from the form.
   */
  private asReturnRecord(
    document: ServerDocument,
    tillId: string,
    input: PurchaseReturnInput,
  ): PurchaseReturnRecord {
    const raw = { ...((document.raw ?? {}) as Record<string, any>), external_id: tillId };
    const record = this.mapServerDebitNote(raw);
    if (!record) throw new Error("The store answered the debit note without returning it.");

    record.server_id = String(document.id);
    record.settlement_type = input.settlement_type;
    record.refund_mode = input.refund_mode;

    return record;
  }

  /**
   * Cancel an existing purchase return: the store gives the units, the charge credit and the
   * supplier's balance back, and keeps the note's number. Whether the note exists here, and whether
   * it is already void, are asked of the store rather than of this machine.
   */
  async cancelPurchaseReturn(returnId: string, reason: string): Promise<{ success: boolean }> {
    if (!reason || !reason.trim()) {
      throw new Error("A cancellation reason is required to cancel a purchase return");
    }

    const stored = await readStorePurchase(returnId);
    if (!stored) throw new Error("Purchase return not found");
    if (String(stored.status ?? "").toLowerCase() === "cancelled") {
      throw new Error("Purchase return is already cancelled");
    }

    const key = `prc_${returnId}_${Date.now()}`;
    await this.runReturnCommand("return.cancel", key, {
      id: String(stored.id ?? returnId),
      reason: reason.trim(),
    });

    return { success: true };
  }

  /**
   * Inward bills a debit note can be raised against — the store's, so a bill sold at another
   * counter or imported from the old panel is returnable from here. A voided bill is not offered:
   * the store refuses a note raised against one.
   */
  async getOriginalBills(): Promise<PurchaseBillForReturn[]> {
    const rows = await listStorePurchases({ module: "purchases" });

    return rows
      .filter((row) => String(row.status ?? "").toLowerCase() !== "cancelled")
      .map((row) => this.mapServerPurchaseBill(row))
      .filter((bill): bill is PurchaseBillForReturn => bill !== null);
  }

  /**
   * The base units a server line covers. A bill pushed by a till stores its billed packs in both
   * `pack_qty` and `qty`, while a migrated line keeps its own units in `qty`, so the pack maths is
   * only applied when the row was packed.
   */
  private serverLineUnits(item: any): number {
    const perPack = Number(item.units_per_pack || 1);
    if (item.total_units != null) return Number(item.total_units);
    if (item.pack_qty != null || perPack > 1) {
      const packs = Number(item.pack_qty ?? item.qty ?? 0);
      return packs * perPack + Number(item.loose_qty || 0);
    }
    return Number(item.qty || 0);
  }

  private mapServerDebitNote(row: any): PurchaseReturnRecord | null {
    if (!row || (row.id == null && !row.invoice_number)) return null;

    const id = String(row.external_id || row.id);
    const createdAt = serverTimeToEpoch(row.created_at) || serverTimeToEpoch(row.invoice_date);
    const items = Array.isArray(row.items) ? row.items : [];

    const lines: PurchaseReturnItem[] = items.map((item: any, index: number) => {
      const units = this.serverLineUnits(item);
      return {
        id: String(item.id ?? `${id}_line_${index}`),
        return_id: id,
        product_id: String(item.product_id ?? ""),
        product_name: item.product_name || "Item",
        hsn_code: item.hsn_code || undefined,
        batch_id: "",
        batch_no: item.batch_no || "",
        expiry_date: item.expiry_date || undefined,
        purchased_qty: units,
        return_qty: units,
        purchase_rate: Number(item.purchase_rate || item.effective_unit_cost || 0),
        gst_percent: Number(item.gst_percent || 0),
        // The server has no per-line reason column; the note's own notes carry the supplier's.
        reason: "other",
        taxable_amount: Number(item.taxable_amount || 0),
        cgst_amount: Number(item.cgst_amount || 0),
        sgst_amount: Number(item.sgst_amount || 0),
        igst_amount: Number(item.igst_amount || 0),
        cess_amount: Number(item.cess_amount || 0),
        total_amount: Number(item.total_amount || 0),
      };
    });

    return {
      id,
      server_id: row.id != null ? String(row.id) : undefined,
      // The store's own series is the note's number; `DN-<id>` is only what a legacy row with no
      // number at all can be called by.
      return_number: String(row.document_number || row.invoice_number || `DN-${row.id}`),
      return_date: String(row.invoice_date || "").slice(0, 10),
      return_time: createdAt ? new Date(createdAt).toTimeString().slice(0, 8) : "",
      original_purchase_number: row.original_purchase_number || row.supplier_invoice_no || undefined,
      supplier_id: String(row.supplier?.external_id ?? row.supplier_id ?? ""),
      supplier_name: row.supplier_name || row.supplier?.name || "Supplier",
      supplier_gstin: row.supplier_gstin || row.supplier?.gstin || undefined,
      supplier_invoice_no: row.supplier_invoice_no || undefined,
      lines,
      subtotal: Number(row.subtotal || 0),
      tax_total: Number(row.tax_total || 0),
      cgst_total: Number(row.cgst_total || 0),
      sgst_total: Number(row.sgst_total || 0),
      igst_total: Number(row.igst_total || 0),
      cess_total: Number(row.cess_total || 0),
      round_off: Number(row.round_off || 0),
      grand_total: Number(row.grand_total || 0),
      settlement_type: (row.settlement_type === "refund" ? "refund" : "credit_adjust") as PurchaseReturnSettlement,
      refund_mode: row.payment_mode || row.refund_mode || undefined,
      status: String(row.status || "").toLowerCase() === "cancelled" ? "cancelled" : "completed",
      cancellation_reason: row.cancel_reason ? String(row.cancel_reason) : undefined,
      cancelled_at: serverTimeToEpoch(row.cancelled_at) || undefined,
      notes: row.notes || undefined,
      created_at: createdAt,
      updated_at: serverTimeToEpoch(row.updated_at) || createdAt,
    };
  }

  private mapServerPurchaseBill(row: any): PurchaseBillForReturn | null {
    if (!row || (row.id == null && !row.invoice_number)) return null;

    return {
      id: String(row.external_id || row.id),
      // The number the inward register shows for this bill, so the picker and the register name the
      // same document; the supplier's own number rides beside it in `supplier_invoice_no`.
      purchase_number: String(row.document_number || row.invoice_number || ""),
      supplier_id: String(row.supplier?.external_id ?? row.supplier_id ?? ""),
      supplier_name: row.supplier_name || row.supplier?.name || "Supplier",
      supplier_gstin: row.supplier_gstin || undefined,
      supplier_invoice_no: row.supplier_invoice_no || undefined,
      purchase_date: String(row.invoice_date || "").slice(0, 10),
      grand_total: Number(row.grand_total || 0),
      subtotal: Number(row.subtotal || 0),
      tax_total: Number(row.tax_total || 0),
      // The till loads a local bill's lines by id; a server bill arrives with them attached.
      lines: (Array.isArray(row.items) ? row.items : []).map((item: any) => ({
        product_id: String(item.product_id ?? ""),
        product_name: item.product_name || "Item",
        hsn_code: item.hsn_code || undefined,
        batch_id: "",
        batch_no: item.batch_no || "",
        expiry_date: item.expiry_date || undefined,
        pack_qty: item.pack_qty ?? undefined,
        loose_qty: Number(item.loose_qty || 0),
        units_per_pack: Number(item.units_per_pack || 1),
        qty: Number(item.qty || 0),
        purchase_rate: Number(item.purchase_rate || 0),
        effective_unit_cost: Number(item.effective_unit_cost || 0),
        taxable_amount: Number(item.taxable_amount || 0),
        gst_percent: Number(item.gst_percent || 0),
      })),
    };
  }

  /**
   * Search and filter the store's note register. The store answers its own book — a note raised at
   * another counter or imported from the panel is on this screen without anything being pulled — and
   * the register read failing is an error the screen shows, never an empty list.
   */
  async getPurchaseReturns(filter?: PurchaseReturnFilter): Promise<PurchaseReturnRecord[]> {
    const rows = await listStorePurchases({
      module: "purchase_returns",
      // The store resolves the party by the key this till's directory holds; comparing that key
      // against the row's own id would drop every note the store had just been asked for.
      supplierId: filter?.supplierId,
    });

    let results = rows
      .map((row) => this.mapServerDebitNote(row))
      .filter((note): note is PurchaseReturnRecord => note !== null)
      .sort((a, b) => (b.created_at || 0) - (a.created_at || 0));

    if (!filter) return results;

    if (filter.startDate) {
      results = results.filter((r) => r.return_date >= filter.startDate!);
    }
    if (filter.endDate) {
      results = results.filter((r) => r.return_date <= filter.endDate!);
    }
    if (filter.status && filter.status !== "all") {
      results = results.filter((r) => r.status === filter.status);
    }
    if (filter.searchQuery && filter.searchQuery.trim()) {
      const q = filter.searchQuery.trim().toLowerCase();
      results = results.filter((r) => {
        const numMatch = r.return_number.toLowerCase().includes(q);
        const origMatch = r.original_purchase_number?.toLowerCase().includes(q);
        const suppMatch = r.supplier_name.toLowerCase().includes(q);
        const invMatch = r.supplier_invoice_no?.toLowerCase().includes(q);
        const itemMatch = r.lines?.some((l) => l.product_name.toLowerCase().includes(q));
        return numMatch || origMatch || suppMatch || invMatch || itemMatch;
      });
    }

    return results;
  }

  /** One note by the key this till filed it under, by the store's row id, or by its printed number. */
  async getPurchaseReturnById(id: string): Promise<PurchaseReturnRecord | null> {
    const stored = await readStorePurchase(id);

    return stored ? this.mapServerDebitNote(stored) : null;
  }
}

export const purchaseReturnService = new PurchaseReturnService();
