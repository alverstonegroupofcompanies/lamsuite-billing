import { sqliteStorage } from "../db/sqliteStorage";
import { connectionStore } from "../data/connectionStore";
import { onlineTransactionService } from "../sync/onlineTransactionService";
import { storeRegistryService } from "../auth/storeRegistryService";
import { storeDeviceService } from "../auth/storeDeviceService";
import { serverTimeToEpoch } from "../dateTimeUtils";
import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";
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
   * Retrieves previous returns against an inward purchase bill
   */
  async getReturnsForPurchase(purchaseNumber: string): Promise<PurchaseReturnRecord[]> {
    if (!purchaseNumber) return [];
    const all = await sqliteStorage.findAll<PurchaseReturnRecord>("purchase_returns");
    return all.filter((r) => r.original_purchase_number === purchaseNumber && r.status !== "cancelled");
  }

  /**
   * Calculates already returned quantities per product & batch for a given purchase bill
   */
  async getReturnedQtyMapForPurchase(purchaseNumber: string): Promise<Map<string, number>> {
    const returns = await this.getReturnsForPurchase(purchaseNumber);
    const map = new Map<string, number>();

    for (const ret of returns) {
      for (const item of ret.lines) {
        const key = `${item.product_id}_${item.batch_no}`;
        map.set(key, (map.get(key) || 0) + item.return_qty);
      }
    }
    return map;
  }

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
    const record = await this.mirrorReturn(document, returnId, input);

    return {
      success: true,
      returnId,
      returnNumber: record.return_number,
      grandTotal: record.grand_total,
      syncState: "synced",
    };
  }

  /** The bill the server will find: its numeric id, never a till-side key it cannot read. */
  private async resolveOriginalBill(
    input: PurchaseReturnInput
  ): Promise<{ id?: string | number; number?: string }> {
    const named = input.original_purchase_id;
    if (!named) return { number: input.original_purchase_number };

    const local = await sqliteStorage.findById<any>("purchase_documents", String(named));
    if (local) {
      return {
        id: local.server_id ?? named,
        number: local.purchase_number ?? input.original_purchase_number,
      };
    }
    return { id: named, number: input.original_purchase_number };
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

  /** The local row is the server's answer, kept for the list and the printed note. */
  private async mirrorReturn(
    document: ServerDocument,
    tillId: string,
    input: PurchaseReturnInput,
  ): Promise<PurchaseReturnRecord> {
    const server = (document.raw ?? {}) as Record<string, any>;
    const items = Array.isArray(server.items) ? server.items : [];
    const now = Date.now();

    // A returned unit is never a pack of it: the server files the note's lines in base units.
    const lines: PurchaseReturnItem[] = items.map((item: any, index: number) => {
      const units = Number(item.qty ?? item.pack_qty ?? 0);
      return {
        id: String(item.id ?? `${tillId}_line_${index}`),
        return_id: tillId,
        product_id: String(item.product_id ?? ""),
        product_name: item.product_name || "Item",
        hsn_code: item.hsn_code || undefined,
        batch_id: "",
        batch_no: item.batch_no || "",
        expiry_date: item.expiry_date || undefined,
        purchased_qty: units,
        return_qty: units,
        purchase_rate: Number(item.purchase_rate ?? 0),
        gst_percent: Number(item.gst_percent ?? 0),
        reason: "other",
        taxable_amount: Number(item.taxable_amount ?? 0),
        cgst_amount: Number(item.cgst_amount ?? 0),
        sgst_amount: Number(item.sgst_amount ?? 0),
        igst_amount: Number(item.igst_amount ?? 0),
        cess_amount: Number(item.cess_amount ?? 0),
        total_amount: Number(item.total_amount ?? 0),
      };
    });

    const record: PurchaseReturnRecord = {
      id: tillId,
      server_id: String(document.id),
      return_number: document.number ?? String(server.invoice_number ?? server.document_number ?? ""),
      return_date: String(server.invoice_date ?? new Date().toISOString()).slice(0, 10),
      return_time: new Date().toTimeString().slice(0, 8),
      original_purchase_id: input.original_purchase_id,
      original_purchase_number: input.original_purchase_number,
      supplier_id: input.supplier_id,
      supplier_name: String(server.supplier_name ?? input.supplier_name),
      supplier_gstin: server.supplier_gstin ?? input.supplier_gstin,
      supplier_invoice_no: server.supplier_invoice_no ?? input.supplier_invoice_no,
      lines,
      subtotal: Number(server.subtotal ?? 0),
      tax_total: Number(server.tax_total ?? 0),
      cgst_total: Number(server.cgst_total ?? 0),
      sgst_total: Number(server.sgst_total ?? 0),
      igst_total: Number(server.igst_total ?? 0),
      cess_total: Number(server.cess_total ?? 0),
      round_off: Number(server.round_off ?? 0),
      grand_total: Number(server.grand_total ?? 0),
      settlement_type: input.settlement_type,
      refund_mode: input.refund_mode,
      status: String(server.status ?? "").toLowerCase() === "cancelled" ? "cancelled" : "completed",
      notes: server.notes ?? input.notes,
      created_at: now,
      updated_at: now,
    };

    await sqliteStorage.insertRecord("purchase_returns", tillId, record as unknown as Record<string, unknown>);
    return record;
  }

  /**
   * Cancel an existing purchase return: the server gives the units, the charge credit
   * and the supplier's balance back, and keeps the note's number.
   */
  async cancelPurchaseReturn(returnId: string, reason: string): Promise<{ success: boolean }> {
    if (!reason || !reason.trim()) {
      throw new Error("A cancellation reason is required to cancel a purchase return");
    }

    const ret = await sqliteStorage.findById<PurchaseReturnRecord>("purchase_returns", returnId);
    if (!ret) throw new Error("Purchase return not found");
    if (ret.status === "cancelled") throw new Error("Purchase return is already cancelled");

    const key = `prc_${returnId}_${Date.now()}`;
    await this.runReturnCommand("return.cancel", key, {
      id: ret.server_id ?? returnId,
      reason: reason.trim(),
    });

    await sqliteStorage.updateRecord("purchase_returns", returnId, {
      status: "cancelled",
      cancellation_reason: reason.trim(),
      cancelled_at: Date.now(),
      updated_at: Date.now(),
    });

    return { success: true };
  }

  /**
   * Debit notes the store holds on the server — a migrated legacy return, a note raised at
   * another counter, or one posted in the admin panel. They were invisible here because the
   * till only ever read its own `purchase_returns` table.
   */
  async getServerPurchaseReturns(): Promise<PurchaseReturnRecord[]> {
    const rows = await this.fetchServerDocuments("purchase_returns");
    return rows
      .map((row: any) => this.mapServerDebitNote(row))
      .filter(Boolean) as PurchaseReturnRecord[];
  }

  /**
   * Inward bills a debit note can be raised against, this device's own plus the server's. The
   * picker used to read `purchase_documents` alone, so goods bought before the till was set up —
   * or at another counter — could not be returned from here.
   */
  async getOriginalBills(): Promise<PurchaseBillForReturn[]> {
    const [local, rows] = await Promise.all([
      sqliteStorage.findAll<PurchaseBillForReturn>("purchase_documents"),
      this.fetchServerDocuments("purchases"),
    ]);

    const known = new Set<string>();
    for (const doc of local) {
      if (doc.id) known.add(String(doc.id));
      if (doc.purchase_number) known.add(String(doc.purchase_number).toLowerCase());
    }

    const bills = [...local];
    for (const row of rows) {
      const bill = this.mapServerPurchaseBill(row);
      if (!bill || known.has(bill.id) || known.has(bill.purchase_number.toLowerCase())) continue;
      bills.push(bill);
    }

    return bills;
  }

  private async fetchServerDocuments(module: string): Promise<any[]> {
    if (connectionStore.serverActionsBlocked()) return [];

    const baseUrl = onlineTransactionService.getEffectiveBaseUrl();
    const deviceHeaders = await storeDeviceService.getDeviceAuthHeaders();
    // The token belongs to a store, so its store is the one to ask about — the registry's local id
    // ("store_main") is not a server store and would be refused as a tenant mismatch.
    const storeId = deviceHeaders["X-Store-Id"] || String(storeRegistryService.getActiveStore()?.id || "1");
    const params = new URLSearchParams({ store_id: storeId, module, per_page: "200" });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);

    try {
      const res = await fetch(`${baseUrl}/api/purchases?${params.toString()}`, {
        headers: {
          Accept: "application/json",
          "X-Store-Id": storeId,
          "Store-Id": storeId,
          // `/api/purchases` is a till route: with no device token the server answers 401, and a
          // silent 401 here looks to the operator exactly like a store with no purchases.
          ...deviceHeaders,
        },
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) return [];
      const json = await res.json();
      return Array.isArray(json?.data) ? json.data : [];
    } catch (_) {
      // A server that will not answer must not empty the screen; the local book stays.
      return [];
    } finally {
      clearTimeout(timer);
    }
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
      return_number: String(row.invoice_number || `DN-${row.id}`),
      return_date: String(row.invoice_date || "").slice(0, 10),
      return_time: "",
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
      notes: row.notes || undefined,
      created_at: createdAt,
      updated_at: serverTimeToEpoch(row.updated_at) || createdAt,
    };
  }

  private mapServerPurchaseBill(row: any): PurchaseBillForReturn | null {
    if (!row || (row.id == null && !row.invoice_number)) return null;

    return {
      id: String(row.external_id || row.id),
      purchase_number: String(row.invoice_number || ""),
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
   * Search and filter purchase returns
   *
   * This device's own notes lead — they carry the per-line reason and any edit the server has not
   * been given — and the server's notes are appended after them.
   */
  async getPurchaseReturns(filter?: PurchaseReturnFilter): Promise<PurchaseReturnRecord[]> {
    const [local, server] = await Promise.all([
      sqliteStorage.findAll<PurchaseReturnRecord>("purchase_returns"),
      this.getServerPurchaseReturns(),
    ]);

    const known = new Set<string>();
    for (const row of local) {
      if (row.id) known.add(String(row.id));
      if (row.return_number) known.add(String(row.return_number).toLowerCase());
    }

    let results = [...local];
    for (const row of server) {
      if (known.has(row.id) || known.has(row.return_number.toLowerCase())) continue;
      results.push(row);
    }

    results.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));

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
    if (filter.supplierId && filter.supplierId !== "all") {
      results = results.filter((r) => r.supplier_id === filter.supplierId);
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

  async getPurchaseReturnById(id: string): Promise<PurchaseReturnRecord | null> {
    return await sqliteStorage.findById<PurchaseReturnRecord>("purchase_returns", id);
  }
}

export const purchaseReturnService = new PurchaseReturnService();
