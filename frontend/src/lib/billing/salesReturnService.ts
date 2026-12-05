import { sqliteStorage } from "../db/sqliteStorage";
import { connectionStore } from "../data/connectionStore";
import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";
import type { SaveOutcome, ServerDocument } from "../data/types";
import { companySettingsService } from "../settings/companySettingsService";
import { counterSequenceService } from "../auth/counterSequenceService";
import { serverTimeToEpoch, storeToday } from "../dateTimeUtils";
import { onlineTransactionService } from "../sync/onlineTransactionService";
import { storeRegistryService } from "../auth/storeRegistryService";
import { storeDeviceService } from "../auth/storeDeviceService";
import {
  formatDocumentNumber,
  nextSerialAfter,
  numberingFor,
  parseSerialNumber,
} from "./documentNumberFormat";
import { returnKey } from "./salesReturnPricing";
import type { InvoiceRecord, InvoiceItemRecord } from "../reports/reportEngine";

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

export function getIndianFinancialYear(date: Date = new Date()): string {
  const month = date.getMonth() + 1; // 1 to 12
  const year = date.getFullYear();
  const startYear = month >= 4 ? year : year - 1;
  const endYear = startYear + 1;
  const s = String(startYear).slice(-2);
  const e = String(endYear).slice(-2);
  return `${s}-${e}`;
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
 * merged sales-return and credit-note history.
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

export class SalesReturnService {
  /**
   * Previews sequential return number following sequences in settings without advancing
   */
  async previewNextReturnNumber(): Promise<string> {
    // CNT-014: a till that is on a counter returns on that counter's own series.
    const counterNumber = counterSequenceService.previewForActive("sales_return");
    if (counterNumber) return counterNumber;

    const settings = await companySettingsService.loadSettings();
    const { prefix, searchPrefix, next, rule } = numberingFor(settings.sequences, "sales_return");

    const allReturns = await sqliteStorage.findAll<SalesReturnRecord>("sales_returns");
    const matching = allReturns.filter((r) => r.return_number?.startsWith(searchPrefix));
    const nextNum = nextSerialAfter(next, matching.map((r) => r.return_number), rule);

    return formatDocumentNumber({ ...rule, prefix }, nextNum);
  }

  /**
   * Generates a sequential, configurable return number following sequences in settings
   */
  async generateNextReturnNumber(): Promise<string> {
    const counterNumber = await counterSequenceService.numberFromActiveCounter("sales_return", true);
    if (counterNumber) return counterNumber;

    const settings = await companySettingsService.loadSettings();
    const { prefix, searchPrefix, next, rule } = numberingFor(settings.sequences, "sales_return");

    const allReturns = await sqliteStorage.findAll<SalesReturnRecord>("sales_returns");
    const matching = allReturns.filter((r) => r.return_number?.startsWith(searchPrefix));
    const nextNum = nextSerialAfter(next, matching.map((r) => r.return_number), rule);

    const docNumber = formatDocumentNumber({ ...rule, prefix }, nextNum);

    await companySettingsService.saveLocalSettings(
      {
        sequences: {
          ...settings.sequences,
          returnPrefix: prefix,
          nextReturnNumber: nextNum + 1,
        },
      });

    return docNumber;
  }

  async syncNextReturnSequence(returnNumber: string): Promise<void> {
    if (!returnNumber) return;
    const settings = await companySettingsService.loadSettings();
    const { rule } = numberingFor(settings.sequences, "sales_return");
    const lastNum = parseSerialNumber(returnNumber, rule.suffix);
    if (lastNum === null) return;
    const currNext = settings.sequences?.nextReturnNumber || 1;
    if (lastNum >= currNext) {
      await companySettingsService.saveLocalSettings(
        {
          sequences: {
            ...settings.sequences,
            returnPrefix: settings.sequences?.returnPrefix || "SR",
            nextReturnNumber: lastNum + 1,
          },
        });
    }
  }

  /**
   * Retrieves previous returns against an original invoice to compute returned quantities
   */
  async getReturnsForInvoice(invoiceNumber: string): Promise<SalesReturnRecord[]> {
    if (!invoiceNumber) return [];
    const all = await sqliteStorage.findAll<SalesReturnRecord>("sales_returns");
    return all.filter((r) => r.original_invoice_number === invoiceNumber && r.status !== "cancelled");
  }

  /**
   * Calculates already returned quantities per product & batch for a given
   * invoice, in base units. Both locally recorded sales returns and credit-note
   * invoices that point at the original invoice are counted.
   */
  async getReturnedQtyMapForInvoice(invoiceNumber: string): Promise<Map<string, number>> {
    if (!invoiceNumber) return new Map();
    const map = new Map<string, number>();
    const add = (productId: string, batchNo: string | undefined, baseUnits: number) => {
      const key = returnKey(productId, batchNo);
      map.set(key, (map.get(key) || 0) + baseUnits);
    };

    const returns = await this.getReturnsForInvoice(invoiceNumber);
    const localReturnIds = new Set(returns.map((ret) => String(ret.id)));
    for (const ret of returns) {
      for (const item of ret.lines) {
        add(
          item.product_id,
          item.batch_no,
          toBaseUnits(item.return_qty, item.loose_qty, item.units_per_pack)
        );
      }
    }

    const allInvoices = await sqliteStorage.findAll<InvoiceRecord>("invoices");
    const creditNotes = allInvoices.filter(
      (inv) =>
        (inv.module_key === "credit_note" || inv.module_key === "sales_return") &&
        (inv as any).original_invoice_number === invoiceNumber &&
        inv.status !== "cancelled" &&
        // Local returns also write a mirror credit-note row with the same id;
        // counting both would double the returned quantity.
        !localReturnIds.has(String(inv.id))
    );
    if (creditNotes.length > 0) {
      const allItems = await sqliteStorage.findAll<InvoiceItemRecord>("invoice_items");
      for (const cn of creditNotes) {
        const cnItems = allItems.filter((it) => String(it.invoice_id) === String(cn.id));
        for (const item of cnItems) {
          add(
            item.product_id,
            item.batch_no,
            toBaseUnits(item.qty, item.loose_qty, item.units_per_pack)
          );
        }
      }
    }

    return map;
  }

  /**
   * Process and save a Sales Return (Credit Note)
   */
  async createSalesReturn(input: SalesReturnInput): Promise<{
    success: boolean;
    returnId: string;
    returnNumber: string;
    grandTotal: number;
    /** Whether the server has actually taken the credit note yet (ONL-001). */
    syncState?: "synced";
  }> {
    if (!input.lines || input.lines.length === 0) {
      throw new Error("Cannot create sales return without any items");
    }
    for (const line of input.lines) {
      if (toBaseUnits(line.return_qty, line.loose_qty, line.units_per_pack) <= 0) {
        throw new Error(`Return quantity for ${line.product_name} must be greater than 0`);
      }
    }

    // ONL-001: the server files the credit note — its number, its units back on the shelf
    // (or deliberately kept off it), the income ledgers it credits and the customer's
    // balance. The till keeps only a mirror of that answer.
    const returnId = `sr_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
    const against = await this.resolveOriginalInvoice(input);
    const payload = {
      external_id: returnId,
      original_invoice_id: against.id ?? null,
      original_invoice_number: against.number ?? null,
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
    const record = await this.mirrorCreditNote(document, returnId, input, against);

    return {
      success: true,
      returnId,
      returnNumber: record.return_number,
      grandTotal: record.grand_total,
      syncState: "synced",
    };
  }

  /** The bill the server will find: its numeric id or the till key it filed it under. */
  private async resolveOriginalInvoice(
    input: SalesReturnInput,
  ): Promise<{ id?: string | number; number?: string }> {
    const named = input.original_invoice_id;
    if (!named) return { number: input.original_invoice_number };

    const local = await sqliteStorage.findById<any>("invoices", String(named));
    if (local) {
      return {
        // A bill this till saved is keyed on the server by its external id, which is the
        // idempotency key it was filed under — not the row's local primary key.
        id: local.server_id ?? local.external_id ?? named,
        number: local.invoice_number ?? input.original_invoice_number,
      };
    }
    return { id: named, number: input.original_invoice_number };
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

  /** The local rows are the server's answer, kept for the list and the printed note. */
  private async mirrorCreditNote(
    document: ServerDocument,
    tillId: string,
    input: SalesReturnInput,
    against: { id?: string | number; number?: string },
  ): Promise<SalesReturnRecord> {
    const server = (document.raw ?? {}) as Record<string, any>;
    const serverItems = Array.isArray(server.items) ? server.items : [];
    const now = Date.now();

    const lines: SalesReturnItem[] = serverItems.map((item: any, index: number) => {
      // The till's own line carries the reason and the shelf decision the server does not
      // keep; match it on the line it was typed for, falling back to position.
      const source =
        input.lines.find(
          (line) =>
            String(line.product_id) === String(item.product_id) &&
            (!item.batch_no || line.batch_no === item.batch_no)
        ) ?? input.lines[index];

      return {
        id: String(item.id ?? `${tillId}_line_${index}`),
        return_id: tillId,
        product_id: String(item.product_id ?? source?.product_id ?? ""),
        product_name: item.product_name || source?.product_name || "Item",
        hsn_code: item.hsn_code || source?.hsn_code,
        batch_id: source?.batch_id ?? "",
        batch_no: item.batch_no || source?.batch_no || "",
        expiry_date: item.expiry_date || source?.expiry_date,
        sold_qty: source?.sold_qty ?? Number(item.qty ?? 0),
        return_qty: Number(item.qty ?? 0),
        loose_qty: Number(item.loose_qty ?? 0),
        units_per_pack: Number(item.units_per_pack ?? 1),
        unit_price: Number(item.unit_price ?? 0),
        discount_percent: Number(item.discount_percent ?? 0),
        discount_amount: Number(item.discount_amount ?? 0),
        gst_percent: Number(item.gst_percent ?? 0),
        taxable_amount: Number(item.taxable_amount ?? 0),
        cgst_amount: Number(item.cgst_amount ?? 0),
        sgst_amount: Number(item.sgst_amount ?? 0),
        igst_amount: Number(item.igst_amount ?? 0),
        total_amount: Number(item.total_amount ?? 0),
        reason: source?.reason ?? "customer_return",
        condition: normalizeStockAction(item.stock_action) ?? source?.condition ?? "restock",
      };
    });

    const grandTotal = Number(server.grand_total ?? 0);
    const refunded = Number(server.paid_amount ?? grandTotal);
    const cancelled = String(server.status ?? "").toLowerCase() === "cancelled";

    const record: SalesReturnRecord = {
      id: tillId,
      server_id: String(document.id),
      return_number: document.number ?? String(server.invoice_number ?? ""),
      return_date: String(server.invoice_date ?? storeToday(companySettingsService.getSettings())).slice(0, 10),
      return_time: new Date().toTimeString().slice(0, 8),
      original_invoice_id:
        input.original_invoice_id ?? (against.id != null ? String(against.id) : undefined),
      original_invoice_number:
        input.original_invoice_number || server.original_invoice_number || against.number,
      original_invoice_date: input.original_invoice_date,
      customer_id: input.customer_id,
      customer_name: String(server.customer_name ?? input.customer_name ?? "Customer"),
      customer_phone: server.customer_phone ?? input.customer_phone,
      customer_gstin: server.customer_gstin ?? input.customer_gstin,
      lines,
      subtotal: Number(server.subtotal ?? 0),
      discount_total: Number(server.discount_total ?? 0),
      tax_total: Number(server.tax_total ?? 0),
      cgst_total: Number(server.cgst_total ?? 0),
      sgst_total: Number(server.sgst_total ?? 0),
      igst_total: Number(server.igst_total ?? 0),
      round_off: Number(server.round_off ?? 0),
      grand_total: grandTotal,
      refund_amount: refunded,
      refund_mode: (server.payment_mode ?? input.refund_mode) as RefundPaymentMode,
      refund_status: refunded >= grandTotal ? "paid" : refunded > 0 ? "partial" : "unpaid",
      status: cancelled ? "cancelled" : "completed",
      notes: server.notes ?? input.notes,
      created_at: now,
      updated_at: now,
    };

    await sqliteStorage.insertRecord("sales_returns", tillId, record as unknown as Record<string, unknown>);

    // The mirror keeps every GST register in the till working off the credit note the
    // server actually filed, never a locally recomputed copy.
    const mirrorInvoice: InvoiceRecord = {
      id: tillId,
      module_key: "credit_note",
      invoice_number: record.return_number,
      invoice_date: record.return_date,
      customer_id: input.customer_id,
      customer_name: record.customer_name,
      customer_gstin: record.customer_gstin,
      place_of_supply: String(server.place_of_supply ?? ""),
      subtotal: record.subtotal,
      taxable_subtotal: Number(server.taxable_subtotal ?? 0),
      discount_total: record.discount_total,
      tax_total: record.tax_total,
      cgst_total: record.cgst_total,
      sgst_total: record.sgst_total,
      igst_total: record.igst_total,
      cess_total: Number(server.cess_total ?? 0),
      round_off: record.round_off,
      grand_total: record.grand_total,
      paid_amount: record.refund_amount,
      payment_mode: record.refund_mode,
      status: cancelled ? "cancelled" : "issued",
      original_invoice_number: record.original_invoice_number,
      created_at: now,
    };
    await sqliteStorage.insertRecord("invoices", tillId, mirrorInvoice);

    for (const item of lines) {
      const mirrorItem: InvoiceItemRecord = {
        id: item.id,
        invoice_id: tillId,
        product_id: item.product_id,
        product_name: item.product_name,
        hsn_code: item.hsn_code,
        batch_no: item.batch_no,
        expiry_date: item.expiry_date,
        qty: item.return_qty,
        loose_qty: item.loose_qty || 0,
        units_per_pack: item.units_per_pack || 1,
        unit_price: item.unit_price,
        discount_percent: item.discount_percent,
        discount_amount: item.discount_amount,
        taxable_amount: item.taxable_amount,
        gst_percent: item.gst_percent,
        cgst_amount: item.cgst_amount,
        sgst_amount: item.sgst_amount,
        igst_amount: item.igst_amount,
        total_amount: item.total_amount,
      };
      await sqliteStorage.insertRecord("invoice_items", item.id, mirrorItem);
    }

    // EXP-02: the income ledgers the server gave back come back negative, exactly as the
    // server stores them, so every till report subtracts them without a special case.
    const chargeRows = Array.isArray(server.charges) ? server.charges : [];
    const chargeStoreId = sqliteStorage.getActiveStoreId() || "";
    for (const [index, row] of chargeRows.entries()) {
      const chargeId = String(row.external_id || row.id || `chg_${tillId}_rev_${index + 1}`);
      await sqliteStorage.insertRecord("invoice_charges", chargeId, {
        id: chargeId,
        external_id: row.external_id ?? chargeId,
        store_id: chargeStoreId,
        invoice_id: tillId,
        seq: Number(row.seq ?? index + 1),
        head_code: String(row.head_code ?? ""),
        head_name: String(row.head_name ?? row.head_code ?? ""),
        note: row.note ?? null,
        spread_method: "value",
        spread_basis_used: "value",
        include_in_assessable: Number(row.include_in_assessable ? 1 : 0),
        place_of_supply: row.place_of_supply ?? null,
        sac_code: row.sac_code ?? null,
        amount: Number(row.amount ?? 0),
        gst_percent: Number(row.gst_percent ?? 0),
        taxable_amount: Number(row.taxable_amount ?? 0),
        cgst_amount: Number(row.cgst_amount ?? 0),
        sgst_amount: Number(row.sgst_amount ?? 0),
        igst_amount: Number(row.igst_amount ?? 0),
        cess_amount: Number(row.cess_amount ?? 0),
        total_amount: Number(row.total_amount ?? 0),
        allocated_amount: Number(row.allocated_amount ?? 0),
        reversed_amount: 0,
        source: String(row.source ?? "return_reversal"),
        created_by: null,
        created_at: now,
        updated_at: now,
      });
    }

    return record;
  }

  /**
   * Cancel an existing sales return: the server gives the shelf units and the ledger
   * credits back and keeps the note's number.
   */
  async cancelSalesReturn(returnId: string, reason: string): Promise<{ success: boolean }> {
    if (!reason || !reason.trim()) {
      throw new Error("A cancellation reason is required to cancel a sales return");
    }

    const ret = await sqliteStorage.findById<SalesReturnRecord>("sales_returns", returnId);
    if (!ret) throw new Error("Sales return not found");
    if (ret.status === "cancelled") throw new Error("Sales return is already cancelled");

    // A note filed before this till kept the server id is matched by the number it printed.
    let serverId: string | number = ret.server_id ?? returnId;
    if (ret.server_id == null) {
      const held = await this.getServerSalesReturns();
      const match = held.find((row) => row.return_number === ret.return_number);
      if (match?.server_id) serverId = match.server_id;
    }

    // ONL-001: the void is the server's — it takes the units back, undoes the ledger
    // credits and keeps the note's number. The till records only that answer.
    const key = `src_${returnId}_${Date.now()}`;
    await this.runReturnCommand("invoice.cancel", key, {
      id: serverId,
      reason: reason.trim(),
    });

    const now = Date.now();
    await sqliteStorage.insertRecord("sales_returns", returnId, {
      ...ret,
      status: "cancelled",
      cancellation_reason: reason.trim(),
      cancelled_at: now,
      updated_at: now,
    });

    const mirrorInvoice = await sqliteStorage.findById<InvoiceRecord>("invoices", returnId);
    if (mirrorInvoice) {
      await sqliteStorage.insertRecord("invoices", returnId, {
        ...mirrorInvoice,
        status: "cancelled",
      });
    }

    return { success: true };
  }

  /**
   * Credit notes the store holds on the server — a legacy migration, a return raised at another
   * counter, or a note created in the admin panel. The till's own table only ever saw the returns
   * typed on this device, so those documents existed in the backend and nowhere in the till.
   */
  async getServerSalesReturns(): Promise<SalesReturnRecord[]> {
    if (connectionStore.serverActionsBlocked()) return [];

    const baseUrl = onlineTransactionService.getEffectiveBaseUrl();
    const deviceHeaders = await storeDeviceService.getDeviceAuthHeaders();
    // The token belongs to a store, so its store is the one to ask about — the registry's local id
    // ("store_main") is not a server store and would be refused as a tenant mismatch.
    const storeId = deviceHeaders["X-Store-Id"] || String(storeRegistryService.getActiveStore()?.id || "1");
    const params = new URLSearchParams({
      store_id: storeId,
      module: "credit_notes",
      per_page: "200",
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);

    try {
      const res = await fetch(`${baseUrl}/api/invoices?${params.toString()}`, {
        headers: {
          Accept: "application/json",
          "X-Store-Id": storeId,
          "Store-Id": storeId,
          // `/api/invoices` is a till route: with no device token the server answers 401, and a
          // silent 401 here looks to the operator exactly like a store with no returns.
          ...deviceHeaders,
        },
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) return [];
      const json = await res.json();
      const rows = Array.isArray(json?.data) ? json.data : [];
      return rows.map((row: any) => this.mapServerCreditNote(row)).filter(Boolean) as SalesReturnRecord[];
    } catch (_) {
      // A server that will not answer must not empty the return screen; the local book stays.
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  private mapServerCreditNote(row: any): SalesReturnRecord | null {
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
      reason: "customer_return",
      condition: item.stock_action === "damaged_discard" || item.stock_action === "quarantine"
        ? item.stock_action
        : "restock",
    }));

    const grandTotal = Number(row.grand_total || 0);
    const refunded = Number(row.paid_amount ?? row.grand_total ?? 0);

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
      notes: row.notes || undefined,
      created_at: createdAt,
      updated_at: serverTimeToEpoch(row.updated_at) || createdAt,
    };
  }

  /**
   * Search and filter sales returns
   *
   * The till's own rows lead: they carry the reason, the restock decision and any edit the server
   * has not been given yet. Server notes are appended for documents this device never held.
   */
  async getSalesReturns(filter?: SalesReturnFilter): Promise<SalesReturnRecord[]> {
    const [local, server] = await Promise.all([
      sqliteStorage.findAll<SalesReturnRecord>("sales_returns"),
      this.getServerSalesReturns(),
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
    if (filter.refundMode && filter.refundMode !== "all") {
      results = results.filter((r) => r.refund_mode.toLowerCase() === filter.refundMode!.toLowerCase());
    }
    if (filter.searchQuery && filter.searchQuery.trim()) {
      const q = filter.searchQuery.trim().toLowerCase();
      results = results.filter((r) => {
        const numMatch = r.return_number.toLowerCase().includes(q);
        const origMatch = r.original_invoice_number?.toLowerCase().includes(q);
        const custMatch = r.customer_name.toLowerCase().includes(q);
        const phoneMatch = r.customer_phone?.includes(q);
        const itemMatch = r.lines?.some((l) => l.product_name.toLowerCase().includes(q));
        return numMatch || origMatch || custMatch || phoneMatch || itemMatch;
      });
    }

    return results;
  }

  async getSalesReturnById(id: string): Promise<SalesReturnRecord | null> {
    return await sqliteStorage.findById<SalesReturnRecord>("sales_returns", id);
  }
}

export const salesReturnService = new SalesReturnService();
