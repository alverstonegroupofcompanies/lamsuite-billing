import { apiRequest, ServerRefusal } from "../data/transport";
import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";
import type { SaveOutcome, ServerDocument } from "../data/types";
import { companySettingsService } from "../settings/companySettingsService";
import { serverTimeToEpoch, storeToday } from "../dateTimeUtils";
import { returnKey } from "./salesReturnPricing";

export type ReturnReason =
  | "damaged"
  | "expired"
  | "near_expiry"
  | "wrong_item"
  | "excess"
  | "customer_return"
  | "other";
export type ReturnCondition = "restock" | "damaged_discard" | "quarantine";
export type RefundPaymentMode = "Cash" | "UPI" | "Card" | "Credit Adjust" | "Store Credit";

export interface SalesReturnLineInput {
  product_id: string;
  product_name: string;
  hsn_code?: string;
  batch_id: string;
  batch_no: string;
  expiry_date?: string;
  sold_qty: number;
  return_qty: number;
  loose_qty?: number;
  units_per_pack?: number;
  unit_price: number;
  discount_percent?: number;
  gst_percent: number;
  reason: ReturnReason;
  condition: ReturnCondition;
}

export interface SalesReturnItem extends SalesReturnLineInput {
  id: string;
  return_id: string;
  discount_amount: number;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_amount: number;
}

/** An income ledger the original bill charged, coming back with its credit note. */
export interface ChargeReversalRow {
  id: string;
  external_id: string;
  seq: number;
  head_code: string;
  head_name: string;
  note: string;
  sac_code: string | null;
  place_of_supply: string | null;
  gst_percent: number;
  /** Negative: a reversal row, so every report that reads charge rows subtracts it. */
  amount: number;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  cess_amount: number;
  total_amount: number;
}

export interface SalesReturnInput {
  original_invoice_id?: string;
  original_invoice_number?: string;
  original_invoice_date?: string;
  customer_id?: string;
  customer_name?: string;
  customer_phone?: string;
  customer_gstin?: string;
  lines: SalesReturnLineInput[];
  refund_mode: RefundPaymentMode;
  refund_amount?: number;
  notes?: string;
  manager_pin_verified?: boolean;
}

export interface SalesReturnRecord {
  id: string;
  server_id?: string;
  return_number: string;
  return_date: string;
  return_time: string;
  original_invoice_id?: string;
  original_invoice_number?: string;
  original_invoice_date?: string;
  customer_id?: string;
  customer_name: string;
  customer_phone?: string;
  customer_gstin?: string;
  lines: SalesReturnItem[];
  subtotal: number;
  discount_total: number;
  tax_total: number;
  cgst_total: number;
  sgst_total: number;
  igst_total: number;
  round_off: number;
  grand_total: number;
  refund_amount: number;
  refund_mode: RefundPaymentMode;
  refund_status: "paid" | "partial" | "unpaid";
  status: "completed" | "draft" | "cancelled";
  cancellation_reason?: string;
  cancelled_at?: number;
  notes?: string;
  /** The income ledgers the store credited back with this note, as the store filed them. */
  charge_reversals?: ChargeReversalRow[];
  created_at: number;
  updated_at: number;
}

export interface SalesReturnFilter {
  searchQuery?: string;
  startDate?: string;
  endDate?: string;
  status?: string;
  refundMode?: string;
}

function normalizeStockAction(value: unknown): ReturnCondition | null {
  return value === "restock" || value === "damaged_discard" || value === "quarantine"
    ? value
    : null;
}

/** One line's return quantity expressed in base units (packs × units_per_pack + loose). */
export function toBaseUnits(
  qty: number | undefined,
  looseQty: number | undefined,
  unitsPerPack: number | undefined
): number {
  const packs = Math.max(0, Number(qty) || 0);
  const loose = Math.max(0, Number(looseQty) || 0);
  const upp = Math.max(1, Math.round(Number(unitsPerPack) || 1));
  return packs * upp + loose;
}

/**
 * Builds the per-line returnable quantity in base units: sold − already returned.
 * `items` are the original invoice lines; `returnedBaseUnits` comes from the
 * credit notes the store holds against that bill.
 */
export function buildReturnableQtyMap(
  items: Array<{
    product_id: string;
    batch_no?: string;
    qty?: number;
    loose_qty?: number;
    units_per_pack?: number;
  }>,
  returnedBaseUnits: Map<string, number>
): Map<string, number> {
  const map = new Map<string, number>();
  for (const item of items) {
    const key = returnKey(item.product_id, item.batch_no);
    const sold = toBaseUnits(item.qty, item.loose_qty, item.units_per_pack);
    const alreadyReturned = returnedBaseUnits.get(key) || 0;
    map.set(key, Math.max(0, sold - alreadyReturned));
  }
  return map;
}

function isCreditNote(row: Record<string, any>): boolean {
  const moduleKey = String(row.module_key ?? "").toLowerCase();

  return moduleKey === "credit_note" || moduleKey === "sales_return" || Number(row.grand_total ?? 0) < 0;
}

export class SalesReturnService {
  /**
   * T3.3 (ONL-002): the credit notes are the store's rows.
   *
   * The till used to keep its own `sales_returns` book and paste the store's notes behind it, so a
   * note raised at another counter was invisible here while a note this device wrote could sit in
   * its book long after the store refused it. One door now, paged until the store runs out: a store
   * that will not answer is a failed list, not an empty one.
   */
  private async fetchNotes(
    query: Record<string, string | number | undefined> = {},
    deps: { fetchFn?: typeof fetch; identity?: { headers: Record<string, string> } } = {},
  ): Promise<SalesReturnRecord[]> {
    const notes: SalesReturnRecord[] = [];

    for (let page = 1; ; page += 1) {
      const response = await apiRequest<Record<string, unknown>>({
        method: "GET",
        path: "/api/invoices",
        query: { module: "credit_notes", per_page: 200, page, ...query },
        timeoutMs: 15000,
        fetchFn: deps.fetchFn,
        identity: deps.identity,
      });
      const rows = Array.isArray(response.body?.data) ? (response.body.data as Record<string, any>[]) : [];
      for (const row of rows) {
        const mapped = this.mapServerCreditNote(row);
        if (mapped) notes.push(mapped);
      }
      const lastPage = Number(response.body?.last_page ?? 1) || 1;
      if (rows.length === 0 || page >= lastPage) break;
    }

    return notes.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  }

  /**
   * Search and filter the store's credit notes. The cashier's filters travel as the store's own
   * query; a note's status is a store column, so "cancelled" is asked for and "completed" is
   * everything the store did not cancel.
   */
  async getSalesReturns(filter?: SalesReturnFilter): Promise<SalesReturnRecord[]> {
    const refundMode = filter?.refundMode && filter.refundMode !== "all" ? filter.refundMode : undefined;
    let results = await this.fetchNotes({
      search: filter?.searchQuery?.trim() || undefined,
      start_date: filter?.startDate,
      end_date: filter?.endDate,
      payment_mode: refundMode,
      status: filter?.status === "cancelled" ? "cancelled" : undefined,
    });

    if (filter?.status === "completed") {
      results = results.filter((r) => r.status === "completed");
    }
    if (refundMode) {
      results = results.filter((r) => r.refund_mode.toLowerCase() === refundMode.toLowerCase());
    }

    return results;
  }

  /**
   * The notes filed against one original bill. The store searches a credit note by the bill it
   * credits, and the exact match is checked here so a bill number that is the prefix of another
   * cannot borrow that bill's returns.
   */
  async getReturnsForInvoice(invoiceNumber: string): Promise<SalesReturnRecord[]> {
    if (!invoiceNumber) return [];
    const notes = await this.fetchNotes({ search: invoiceNumber });

    return notes.filter(
      (r) => r.original_invoice_number === invoiceNumber && r.status !== "cancelled"
    );
  }

  /**
   * Already-returned base units per product and batch, straight from the store's notes: a return
   * typed at another counter and a note issued in the panel both reduce what this counter may give
   * back. A store that will not answer throws — the screen must not price a return off a guess.
   */
  async getReturnedQtyMapForInvoice(invoiceNumber: string): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (!invoiceNumber) return map;

    for (const ret of await this.getReturnsForInvoice(invoiceNumber)) {
      for (const item of ret.lines) {
        const key = returnKey(item.product_id, item.batch_no);
        map.set(key, (map.get(key) || 0) + toBaseUnits(item.return_qty, item.loose_qty, item.units_per_pack));
      }
    }

    return map;
  }

  /**
   * Process and save a Sales Return (Credit Note).
   *
   * ONL-001: the server files the note — its number (DOC-012: assigned when the write commits,
   * never minted here), its units back on the shelf or deliberately kept off it, the income ledgers
   * it credits and the customer's balance. The till keeps nothing of its own.
   */
  async createSalesReturn(input: SalesReturnInput): Promise<{
    success: boolean;
    returnId: string;
    returnNumber: string;
    grandTotal: number;
    syncState: "synced";
  }> {
    if (!input.lines || input.lines.length === 0) {
      throw new Error("Cannot create sales return without any items");
    }
    for (const line of input.lines) {
      if (toBaseUnits(line.return_qty, line.loose_qty, line.units_per_pack) <= 0) {
        throw new Error(`Return quantity for ${line.product_name} must be greater than 0`);
      }
    }

    const returnId = `sr_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
    const payload = {
      external_id: returnId,
      original_invoice_id: input.original_invoice_id ?? null,
      original_invoice_number: input.original_invoice_number ?? null,
      customer_phone: input.customer_phone,
      refund_mode: input.refund_mode,
      refund_amount: input.refund_amount,
      notes: input.notes,
      items: input.lines.map((line) => ({
        product_id: line.product_id,
        product_name: line.product_name,
        hsn_code: line.hsn_code,
        batch_no: line.batch_no,
        expiry_date: line.expiry_date,
        qty: line.return_qty,
        loose_qty: line.loose_qty || 0,
        units_per_pack: line.units_per_pack || 1,
        rate: line.unit_price,
        unit_price: line.unit_price,
        gst_percent: line.gst_percent,
        reason: line.reason,
        // The server restocks from its own lines, so it has to be told which ones the
        // operator deliberately kept off the shelf.
        stock_action: line.condition,
      })),
    };

    const document = await this.runReturnCommand("return.sales", returnId, payload);
    const record = this.asFiledReturn(document, returnId, input);

    return {
      success: true,
      returnId,
      returnNumber: record.return_number,
      grandTotal: record.grand_total,
      syncState: "synced",
    };
  }

  private async runReturnCommand(
    kind: "return.sales" | "invoice.cancel",
    key: string,
    payload: Record<string, unknown>,
  ): Promise<ServerDocument> {
    let outcome: SaveOutcome;
    try {
      outcome = await writeResolver.run({ key, kind, payload });
    } catch (error) {
      if (error instanceof SaveInProgressError) {
        throw new Error("A return is already being saved. Wait for the server's answer.");
      }
      throw error;
    }

    if (outcome.status === "saved") return outcome.document;

    if (outcome.status === "not_saved") {
      const rule = parseBusinessRuleError(outcome.body ?? null);
      throw new Error(
        rule ? formatBusinessRuleError(rule) : (outcome.reason || "The server refused the return.")
      );
    }

    uncertainSavesStore.record({ key, kind, payload }, outcome);
    throw new Error(
      "The server never confirmed this return. Do not post it again — retry it from Failed saves."
    );
  }

  /** The note the store filed, with the reason and shelf decision the operator gave. */
  private asFiledReturn(
    document: ServerDocument,
    tillId: string,
    input: SalesReturnInput,
  ): SalesReturnRecord {
    const server = (document.raw ?? {}) as Record<string, any>;
    const base = this.mapServerCreditNote({ ...server, id: server.id ?? document.id });
    const now = Date.now();
    if (!base) {
      return {
        id: tillId,
        return_number: document.number ?? String(server.invoice_number ?? ""),
        return_date: String(server.invoice_date ?? storeToday(companySettingsService.getSettings())).slice(0, 10),
        return_time: new Date().toTimeString().slice(0, 8),
        customer_name: input.customer_name ?? "Customer",
        lines: [],
        subtotal: 0,
        discount_total: 0,
        tax_total: 0,
        cgst_total: 0,
        sgst_total: 0,
        igst_total: 0,
        round_off: 0,
        grand_total: Number(server.grand_total ?? 0),
        refund_amount: 0,
        refund_mode: input.refund_mode,
        refund_status: "unpaid",
        status: "completed",
        created_at: now,
        updated_at: now,
      };
    }

    const serverItems = Array.isArray(server.items) ? server.items : [];
    const lines: SalesReturnItem[] = base.lines.map((item, index) => {
      // The server does not keep the reason a customer gave or the batch row id; the line the
      // operator typed supplies those, matched on the line it was typed for.
      const source = input.lines.find(
        (line) =>
          String(line.product_id) === String(item.product_id) &&
          (!item.batch_no || line.batch_no === item.batch_no)
      ) ?? input.lines[index];

      return {
        ...item,
        return_id: tillId,
        batch_id: source?.batch_id ?? "",
        sold_qty: source?.sold_qty ?? item.return_qty,
        reason: source?.reason ?? item.reason,
        condition: normalizeStockAction(serverItems[index]?.stock_action) ?? source?.condition ?? "restock",
      };
    });

    return {
      ...base,
      id: tillId,
      server_id: document.id != null ? String(document.id) : base.server_id,
      original_invoice_id: input.original_invoice_id ?? base.original_invoice_id,
      original_invoice_number: input.original_invoice_number || base.original_invoice_number,
      original_invoice_date: input.original_invoice_date ?? base.original_invoice_date,
      customer_id: input.customer_id ?? base.customer_id,
      customer_name: base.customer_name || input.customer_name || "Customer",
      customer_phone: base.customer_phone || input.customer_phone,
      customer_gstin: base.customer_gstin || input.customer_gstin,
      refund_mode: (server.payment_mode ?? input.refund_mode) as RefundPaymentMode,
      notes: server.notes ?? input.notes,
      lines,
      return_time: new Date().toTimeString().slice(0, 8),
      created_at: base.created_at || now,
      updated_at: now,
    };
  }

  /**
   * Cancel an existing sales return: the store gives the shelf units and the ledger credits back
   * and keeps the note's printed number. Nothing is cancelled on the device first, so a store that
   * refuses leaves the note exactly as it was.
   */
  async cancelSalesReturn(returnId: string, reason: string): Promise<{ success: boolean }> {
    if (!reason || !reason.trim()) {
      throw new Error("A cancellation reason is required to cancel a sales return");
    }

    const note = await this.getSalesReturnById(returnId);
    if (!note) throw new Error("Sales return not found");
    if (note.status === "cancelled") throw new Error("Sales return is already cancelled");

    await this.runReturnCommand("invoice.cancel", `src_${returnId}_${Date.now()}`, {
      // The door finds the note by its store id, and by the number it printed or the key the till
      // filed it under when this device has never seen the id.
      id: note.server_id ?? note.return_number ?? note.id,
      reason: reason.trim(),
    });

    return { success: true };
  }

  /** One note as the store holds it, or `null` when the store has no such note. */
  async getSalesReturnById(id: string): Promise<SalesReturnRecord | null> {
    if (!id) return null;
    try {
      const response = await apiRequest<Record<string, unknown>>({
        method: "GET",
        path: `/api/invoices/${encodeURIComponent(id)}`,
        timeoutMs: 10000,
      });
      const row = (response.body?.invoice ?? response.body) as Record<string, any>;
      if (!row || !isCreditNote(row)) return null;

      return this.mapServerCreditNote(row);
    } catch (err) {
      if (err instanceof ServerRefusal && err.status === 404) return null;
      throw err;
    }
  }

  mapServerCreditNote(row: any): SalesReturnRecord | null {
    if (!row || (row.id == null && !row.invoice_number)) return null;

    const id = String(row.external_id || row.id);
    const createdAt = serverTimeToEpoch(row.created_at) || serverTimeToEpoch(row.invoice_date);
    const items = Array.isArray(row.items) ? row.items : [];
    const qtyOf = (item: any) => Number(item.qty ?? item.return_qty ?? 0);

    const lines: SalesReturnItem[] = items.map((item: any, index: number) => ({
      id: String(item.id ?? `${id}_line_${index}`),
      return_id: id,
      product_id: String(item.product_id ?? ""),
      product_name: item.product_name || "Item",
      hsn_code: item.hsn_code || undefined,
      batch_id: "",
      batch_no: item.batch_no || "",
      expiry_date: item.expiry_date || undefined,
      sold_qty: qtyOf(item),
      return_qty: qtyOf(item),
      loose_qty: Number(item.loose_qty || 0),
      units_per_pack: Number(item.units_per_pack || 1),
      unit_price: Number(item.unit_price || 0),
      discount_percent: Number(item.discount_percent || 0),
      discount_amount: Number(item.discount_amount || 0),
      taxable_amount: Number(item.taxable_amount || 0),
      gst_percent: Number(item.gst_percent || 0),
      cgst_amount: Number(item.cgst_amount || 0),
      sgst_amount: Number(item.sgst_amount || 0),
      igst_amount: Number(item.igst_amount || 0),
      total_amount: Number(item.total_amount || 0),
      // The server keeps the restock decision on the line but not the reason a customer gave.
      reason: item.reason || "customer_return",
      condition: item.stock_action === "damaged_discard" || item.stock_action === "quarantine"
        ? item.stock_action
        : "restock",
    }));

    const grandTotal = Number(row.grand_total || 0);
    const refunded = Number(row.paid_amount ?? row.grand_total ?? 0);
    const chargeRows = Array.isArray(row.charges) ? row.charges : [];
    const chargeReversals: ChargeReversalRow[] = chargeRows.map((row: any, index: number) => ({
      id: String(row.external_id || row.id || `${id}_rev_${index + 1}`),
      external_id: String(row.external_id || row.id || `${id}_rev_${index + 1}`),
      seq: Number(row.seq ?? index + 1),
      head_code: String(row.head_code ?? ""),
      head_name: String(row.head_name ?? row.head_code ?? ""),
      note: row.note ?? "",
      sac_code: row.sac_code ?? null,
      place_of_supply: row.place_of_supply ?? null,
      gst_percent: Number(row.gst_percent ?? 0),
      amount: Number(row.amount ?? 0),
      taxable_amount: Number(row.taxable_amount ?? 0),
      cgst_amount: Number(row.cgst_amount ?? 0),
      sgst_amount: Number(row.sgst_amount ?? 0),
      igst_amount: Number(row.igst_amount ?? 0),
      cess_amount: Number(row.cess_amount ?? 0),
      total_amount: Number(row.total_amount ?? 0),
    }));

    return {
      id,
      server_id: row.id != null ? String(row.id) : undefined,
      return_number: String(row.invoice_number || `CN-${row.id}`),
      return_date: String(row.invoice_date || "").slice(0, 10),
      return_time: "",
      original_invoice_id: row.original_invoice_id ? String(row.original_invoice_id) : undefined,
      original_invoice_number: row.original_invoice_number || undefined,
      original_invoice_date: row.original_invoice_date
        ? String(row.original_invoice_date).slice(0, 10)
        : undefined,
      customer_id: row.customer_id ? String(row.customer_id) : undefined,
      customer_name: row.customer_name || row.customer?.name || "Walk-in Customer",
      customer_phone: row.customer_phone || row.customer?.phone || "",
      customer_gstin: row.customer_gstin || row.customer?.gstin || "",
      lines,
      subtotal: Number(row.subtotal || 0),
      discount_total: Number(row.discount_total || 0),
      tax_total: Number(row.tax_total || 0),
      cgst_total: Number(row.cgst_total || 0),
      sgst_total: Number(row.sgst_total || 0),
      igst_total: Number(row.igst_total || 0),
      round_off: Number(row.round_off || 0),
      grand_total: grandTotal,
      refund_amount: refunded,
      refund_mode: (row.payment_mode || "Cash") as RefundPaymentMode,
      refund_status:
        Math.abs(refunded) >= Math.abs(grandTotal) && grandTotal !== 0
          ? "paid"
          : refunded
            ? "partial"
            : "unpaid",
      status: String(row.status || "").toLowerCase() === "cancelled" ? "cancelled" : "completed",
      cancellation_reason: row.cancel_reason || undefined,
      cancelled_at: serverTimeToEpoch(row.cancelled_at) || undefined,
      notes: row.notes || undefined,
      charge_reversals: chargeReversals.length ? chargeReversals : undefined,
      created_at: createdAt,
      updated_at: serverTimeToEpoch(row.updated_at) || createdAt,
    };
  }
}

export const salesReturnService = new SalesReturnService();
