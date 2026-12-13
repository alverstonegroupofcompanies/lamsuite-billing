import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { listBills, readInvoice, readInvoiceCharges } from "../data/serverInvoice";
import type { ServerBillHistoryEntry, ServerBillLine, ServerInvoiceCharge } from "../data/serverInvoice";
import { ServerRefusal, apiRequest } from "../data/transport";
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";
import type { SaveOutcome, ServerDocument } from "../data/types";
import type { PosCartLine } from "./posCartService";
import { resolveBatchUnitsPerPack } from "../masters/productsStore";
import { calculateInvoiceTotals, type BillingLineInput, type InvoiceTotals } from "./billingCalculations";
import type { InvoicePaymentRecord, PaymentTenderLine } from "./billingTenderService";
import {
  chargesFromPayload,
  invoiceChargePayload,
  type ResolvedInvoiceCharge,
} from "./invoiceCharges";
import { companySettingsService } from "../settings/companySettingsService";
import { addDaysToDateString, getStoreTimezone, storeToday } from "../dateTimeUtils";

export interface InvoiceAuditEntry {
  timestamp: number;
  user: string;
  action: "CREATED" | "EDITED" | "CANCELLED";
  reason?: string;
  diffSummary?: string;
  oldTotal?: number;
  newTotal?: number;
  approvedBy?: string;
  approvalId?: string;
  approvalMode?: string;
}

/** Short-lived grant returned by the server after manager / one-time PIN approval. */
export interface InvoiceEditApproval {
  id: string;
  token: string;
  mode: string;
  approvedByName: string;
}

export interface InvoiceRecord {
  id: string;
  server_id?: number;
  store_id?: string | number;
  store_code?: string;
  module_key: string;
  invoice_number: string;
  invoice_date: string; // YYYY-MM-DD
  created_at_time?: string;
  customer_id?: string;
  customer_name?: string;
  customer_phone?: string;
  customer_gstin?: string;
  customer_address?: string;
  place_of_supply?: string;
  store_state_code?: string;
  tax_type?: "intra_state" | "inter_state" | string;
  subtotal: number;
  taxable_subtotal?: number;
  discount_total: number;
  tax_total: number;
  cgst_total?: number;
  sgst_total?: number;
  igst_total?: number;
  cess_total?: number;
  round_off: number;
  grand_total: number;
  paid_amount: number;
  payment_mode: string;
  payment_status?: "paid" | "partially_paid" | "unpaid";
  payments?: InvoicePaymentRecord[];
  status: "issued" | "cancelled" | "converted";
  cancel_reason?: string;
  is_revised?: boolean | number;
  /** IST-018: set once the bill was sent to a linked store; the document's own status. */
  inter_store_status?: string;
  inter_store_to_store?: string;
  inter_store_document_id?: number;
  user_counter?: string;
  sync_state?: string;
  patient_name?: string;
  doctor_name?: string;
  doctor_reg_no?: string;
  // Who vouched for a restricted pack. The PIN they typed is never kept.
  pharmacist_id?: string;
  pharmacist_name?: string;
  pharmacist_reg_no?: string;
  pharmacist_confirmed_at?: number;
  notes?: string;
  external_id?: string;
  bill_discount_percent?: number;
  bill_discount_amount?: number;
  // Statutory compliance registry (recorded in the admin panel; pulled on demand)
  irn?: string;
  irn_ack_no?: string;
  irn_ack_date?: string;
  irn_qr?: string;
  irn_status?: string;
  irn_cancelled_at?: string;
  irn_cancel_reason?: string;
  irn_error?: string;
  irn_status_effective?: string;
  irn_applicable?: boolean;
  ewb_number?: string;
  ewb_date?: string;
  ewb_valid_until?: string;
  ewb_status?: string;
  ewb_status_effective?: string;
  ewb_applicable?: boolean;
  created_at: number;
  updated_at: number;
}

export interface InvoiceItemRecord {
  id: string;
  invoice_id: string;
  product_id: string;
  product_name: string;
  hsn_code?: string;
  batch_no: string;
  expiry_date: string;
  qty: number;
  loose_qty?: number;
  free_qty?: number;
  free_loose_qty?: number;
  units_per_pack?: number;
  unit_price: number;
  mrp?: number;
  discount_percent?: number;
  discount_amount?: number;
  taxable_amount?: number;
  gst_percent: number;
  tax_amount?: number;
  cgst_amount?: number;
  sgst_amount?: number;
  igst_amount?: number;
  cess_percent?: number;
  cess_amount?: number;
  total_amount: number;
}

export interface InvoiceFilterCriteria {
  searchQuery?: string;
  dateRange?: "today" | "yesterday" | "last7days" | "month" | "all" | "custom";
  startDate?: string;
  endDate?: string;
  paymentMode?: string;
  status?: string;
}

export interface InvoiceDiffResult {
  hasChanges: boolean;
  oldTotal: number;
  newTotal: number;
  totalDiff: number;
  changes: Array<{
    type: "ADDED" | "REMOVED" | "MODIFIED";
    productName: string;
    batchNo: string;
    oldQty?: number;
    newQty?: number;
    oldRate?: number;
    newRate?: number;
    oldAmount?: number;
    newAmount?: number;
  }>;
}

type ComplianceFields = Pick<
  InvoiceRecord,
  | "irn"
  | "irn_ack_no"
  | "irn_ack_date"
  | "irn_qr"
  | "irn_status"
  | "irn_cancelled_at"
  | "irn_cancel_reason"
  | "irn_error"
  | "irn_status_effective"
  | "irn_applicable"
  | "ewb_number"
  | "ewb_date"
  | "ewb_valid_until"
  | "ewb_status"
  | "ewb_status_effective"
  | "ewb_applicable"
>;

function extractComplianceFields(raw: any): ComplianceFields {
  return {
    irn: raw?.irn ?? undefined,
    irn_ack_no: raw?.irn_ack_no ?? undefined,
    irn_ack_date: raw?.irn_ack_date ?? undefined,
    irn_qr: raw?.irn_qr ?? undefined,
    irn_status: raw?.irn_status ?? undefined,
    irn_cancelled_at: raw?.irn_cancelled_at ?? undefined,
    irn_cancel_reason: raw?.irn_cancel_reason ?? undefined,
    irn_error: raw?.irn_error ?? undefined,
    irn_status_effective: raw?.irn_status_effective ?? undefined,
    irn_applicable: raw?.irn_applicable ?? undefined,
    ewb_number: raw?.ewb_number ?? undefined,
    ewb_date: raw?.ewb_date ?? undefined,
    ewb_valid_until: raw?.ewb_valid_until ?? undefined,
    ewb_status: raw?.ewb_status ?? undefined,
    ewb_status_effective: raw?.ewb_status_effective ?? undefined,
    ewb_applicable: raw?.ewb_applicable ?? undefined,
  };
}

/**
 * The name the server answers to for this bill: the row it filed, else the durable key this till
 * minted for it, else the number it printed. A local-only id is the last resort, never the first.
 */
function serverInvoiceRef(invoice: InvoiceRecord): string {
  const named = [invoice.server_id, invoice.external_id, invoice.invoice_number, invoice.id]
    .map((value) => (value === undefined || value === null ? "" : String(value).trim()))
    .find((value) => value !== "");

  return named ?? "";
}

/** The bill's lines as the store filed them, in the shape the edit screen and the print build read. */
function asItemRecord(line: ServerBillLine): InvoiceItemRecord {
  return {
    id: line.id,
    invoice_id: line.invoice_id,
    product_id: line.product_id,
    product_name: line.product_name,
    hsn_code: line.hsn_code ?? undefined,
    batch_no: line.batch_no,
    expiry_date: line.expiry_date ?? "",
    qty: line.qty,
    loose_qty: line.loose_qty,
    free_qty: line.free_qty,
    free_loose_qty: line.free_loose_qty,
    units_per_pack: line.units_per_pack,
    unit_price: line.unit_price,
    mrp: line.mrp ?? undefined,
    discount_percent: line.discount_percent,
    discount_amount: line.discount_amount,
    taxable_amount: line.taxable_amount,
    gst_percent: line.gst_percent,
    tax_amount: line.tax_amount,
    cgst_amount: line.cgst_amount,
    sgst_amount: line.sgst_amount,
    igst_amount: line.igst_amount,
    cess_percent: line.cess_percent,
    cess_amount: line.cess_amount,
    total_amount: line.total_amount,
  };
}

/**
 * The drawer's audit list is the store's trail: every revision and void the server filed, with the
 * approver's grant and the counter that pressed it. There is no till-side notebook behind it any more.
 */
function asAuditEntry(entry: ServerBillHistoryEntry): InvoiceAuditEntry {
  const at = entry.at ? new Date(entry.at).getTime() : NaN;

  return {
    timestamp: Number.isFinite(at) ? at : Date.now(),
    user: entry.actor ?? entry.counter_code ?? "Counter",
    action: entry.action === "cancelled" ? "CANCELLED" : "EDITED",
    reason: entry.reason ?? undefined,
    diffSummary: entry.summary ?? undefined,
    oldTotal: entry.old_total ?? undefined,
    newTotal: entry.new_total ?? undefined,
    approvalId: entry.approval_id ?? undefined,
    approvalMode: entry.approval_mode ?? undefined,
  };
}

const REGISTER_PAGE_SIZE = 200;
const REGISTER_MAX_PAGES = 10;

export class InvoiceManagementService {
  /**
   * ONL-002: the register is the store's list. The till sends the window and the filters the
   * cashier set, and shows what comes back — a store that cannot answer is a failed load, never
   * the bills this machine happened to keep. The store is the counter's token (R12), so nothing
   * here names one.
   */
  async listInvoices(filters?: InvoiceFilterCriteria): Promise<InvoiceRecord[]> {
    const settings = companySettingsService.getSettings();
    const storeTimeZone = getStoreTimezone(settings);
    const todayStr = storeToday(settings);

    let startDate = filters?.startDate;
    let endDate = filters?.endDate;

    if (filters?.dateRange === "today") {
      startDate = todayStr;
      endDate = todayStr;
    } else if (filters?.dateRange === "yesterday") {
      const yesterdayStr = addDaysToDateString(todayStr, -1);
      startDate = yesterdayStr;
      endDate = yesterdayStr;
    } else if (filters?.dateRange === "last7days") {
      startDate = addDaysToDateString(todayStr, -6);
      endDate = todayStr;
    } else if (filters?.dateRange === "month") {
      const lastDayOfMonth = new Date(
        Date.UTC(Number(todayStr.slice(0, 4)), Number(todayStr.slice(5, 7)), 0)
      ).getUTCDate();
      startDate = `${todayStr.slice(0, 7)}-01`;
      endDate = `${todayStr.slice(0, 7)}-${String(lastDayOfMonth).padStart(2, "0")}`;
    } else if (filters?.dateRange === "all") {
      startDate = undefined;
      endDate = undefined;
    } else if (!filters?.dateRange && !filters?.startDate) {
      startDate = todayStr;
      endDate = todayStr;
    }

    // A date typed in the search box asks for that day's bills, which is a window the store can
    // answer — the register's own search only matches numbers, names, phones and products.
    const query = filters?.searchQuery?.trim() ?? "";
    const queryDate = (() => {
      if (!query) return null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(query)) return query;
      const dmy = query.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
      if (!dmy) return null;
      return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
    })();
    const searchAsDate = queryDate !== null && !filters?.startDate && !filters?.endDate;

    const bills: InvoiceRecord[] = [];
    for (let page = 1; page <= REGISTER_MAX_PAGES; page++) {
      const list = await listBills(
        {
          page,
          perPage: REGISTER_PAGE_SIZE,
          startDate: searchAsDate ? queryDate ?? undefined : startDate,
          endDate: searchAsDate ? queryDate ?? undefined : endDate,
          status: filters?.status,
          paymentMode: filters?.paymentMode,
          search: searchAsDate ? undefined : query || undefined,
          timeZone: storeTimeZone,
        },
        { timeoutMs: 8000 }
      );

      bills.push(...list.bills);
      if (page >= list.lastPage) break;
    }

    return bills;
  }

  /**
   * T3.3 (ONL-002): one bill, its lines, its ledgers and its trail — all as the store filed them.
   *
   * A bill the store has never taken is `null`, which the screens say as "not found". A store that
   * does not answer throws, because "unreachable" is not evidence that the bill does not exist.
   */
  async getInvoiceWithDetails(
    invoiceIdOrNumber: string
  ): Promise<{ invoice: InvoiceRecord; items: InvoiceItemRecord[]; auditLog: InvoiceAuditEntry[]; charges: ServerInvoiceCharge[] } | null> {
    try {
      const detail = await readInvoice(invoiceIdOrNumber, {
        timeZone: getStoreTimezone(companySettingsService.getSettings()),
        timeoutMs: 8000,
      });

      return {
        invoice: detail.bill,
        items: detail.items.map(asItemRecord),
        auditLog: detail.history.map(asAuditEntry),
        charges: detail.charges,
      };
    } catch (err) {
      if (err instanceof ServerRefusal && err.status === 404) return null;
      throw err;
    }
  }

  /**
   * The IRN / e-way bill registry entry the store holds for this bill. Compliance references are
   * recorded in the admin panel after the bill is filed, so the drawer re-reads them on demand.
   * Nothing is cached: the next read asks the store again.
   */
  async refreshCompliance(invoiceIdOrNumber: string): Promise<ComplianceFields | null> {
    try {
      const detail = await readInvoice(invoiceIdOrNumber, { timeoutMs: 4000 });
      const compliance = extractComplianceFields(detail.bill);
      const hasCompliance = Object.values(compliance).some((v) => v !== undefined && v !== null && v !== "");

      return hasCompliance ? compliance : null;
    } catch {
      return null;
    }
  }

  /**
   * Compute a structured diff between original invoice items and revised cart lines
   */
  computeDiff(originalItems: InvoiceItemRecord[], newLines: PosCartLine[]): InvoiceDiffResult {
    const changes: InvoiceDiffResult["changes"] = [];
    const origMap = new Map<string, InvoiceItemRecord>();

    for (const it of originalItems) {
      const key = `${it.product_id}_${it.batch_no}`;
      origMap.set(key, it);
    }

    const processedKeys = new Set<string>();

    for (const line of newLines) {
      const key = `${line.product.id}_${line.selectedBatch.batch_no}`;
      processedKeys.add(key);

      const orig = origMap.get(key);
      if (!orig) {
        changes.push({
          type: "ADDED",
          productName: line.product.name,
          batchNo: line.selectedBatch.batch_no,
          newQty: line.qty,
          newRate: line.unit_price,
          newAmount: line.calculated.total_amount,
        });
      } else {
        const qtyChanged =
          orig.qty !== line.qty ||
          (orig.loose_qty || 0) !== (line.loose_qty || 0) ||
          (orig.free_qty || 0) !== (line.free_qty || 0) ||
          (orig.free_loose_qty || 0) !== (line.free_loose_qty || 0);
        const rateChanged = Math.abs(orig.unit_price - line.unit_price) > 0.01;

        if (qtyChanged || rateChanged) {
          changes.push({
            type: "MODIFIED",
            productName: line.product.name,
            batchNo: line.selectedBatch.batch_no,
            oldQty: orig.qty,
            newQty: line.qty,
            oldRate: orig.unit_price,
            newRate: line.unit_price,
            oldAmount: orig.total_amount,
            newAmount: line.calculated.total_amount,
          });
        }
      }
    }

    for (const [key, orig] of origMap.entries()) {
      if (!processedKeys.has(key)) {
        changes.push({
          type: "REMOVED",
          productName: orig.product_name,
          batchNo: orig.batch_no,
          oldQty: orig.qty,
          oldRate: orig.unit_price,
          oldAmount: orig.total_amount,
        });
      }
    }

    const oldTotal = originalItems.reduce((acc, it) => acc + (it.total_amount || 0), 0);
    const newTotal = newLines.reduce((acc, l) => acc + l.calculated.total_amount, 0);

    return {
      hasChanges: changes.length > 0 || Math.abs(oldTotal - newTotal) > 0.01,
      oldTotal: Math.round(oldTotal * 100) / 100,
      newTotal: Math.round(newTotal * 100) / 100,
      totalDiff: Math.round((newTotal - oldTotal) * 100) / 100,
      changes,
    };
  }

  /**
   * EXP-02: the income-ledger rows this bill carries are the store's rows. The edit screen reloads
   * them into the cart and the revision re-prices them, so a revision never drops money the
   * customer was charged.
   */
  async getInvoiceChargeRows(invoiceId: string): Promise<ServerInvoiceCharge[]> {
    return readInvoiceCharges(invoiceId, { timeoutMs: 8000 });
  }

  /**
   * ONL-001 — one invoice command through the seam. A refusal is the server's answer and is
   * shown as it reads; an unanswered write is recorded for Failed saves under the same key, so a
   * retry asks about that bill instead of filing a second one.
   */
  private async runInvoiceCommand(
    kind: "invoice.revise" | "invoice.cancel",
    key: string,
    payload: Record<string, unknown>
  ): Promise<ServerDocument> {
    let outcome: SaveOutcome;
    try {
      outcome = await writeResolver.run({ key, kind, payload });
    } catch (error) {
      if (error instanceof SaveInProgressError) {
        throw new Error("This bill is already being saved. Wait for the server's answer.");
      }
      throw error;
    }

    if (outcome.status === "saved") return outcome.document;

    if (outcome.status === "not_saved") {
      const rule = parseBusinessRuleError(outcome.body ?? null);
      throw new Error(rule ? formatBusinessRuleError(rule) : outcome.reason || "The server refused the bill.");
    }

    uncertainSavesStore.record({ key, kind, payload }, outcome);
    throw new Error("The server never confirmed this bill. Do not save it again — retry it from Failed saves.");
  }

  /**
   * ONL-001 — revise a bill the store filed. The till sends the lines, the income ledgers and the
   * tender in front of the operator; the server re-prices them, moves only the stock that differs,
   * keeps the number it issued and files the revision in the bill's own trail.
   */
  async saveInvoiceEdit(
    originalInvoiceId: string,
    payload: {
      lines: PosCartLine[];
      customerName: string;
      customerPhone: string;
      customerGstin?: string;
      paymentMode?: string;
      notes?: string;
      reason?: string;
      operatorUser?: string;
      approval?: InvoiceEditApproval;
      /** The income-ledger rows as revised on screen; absent reloads the bill's stored rows. */
      charges?: ResolvedInvoiceCharge[];
    }
  ): Promise<{ success: boolean; invoiceId: string }> {
    const existing = await this.getInvoiceWithDetails(originalInvoiceId);
    if (!existing) {
      throw new Error(`Invoice ${originalInvoiceId} not found`);
    }

    const { invoice: originalInvoice, items: originalItems } = existing;

    if (originalInvoice.status === "cancelled") {
      throw new Error("Cancelled invoices cannot be edited.");
    }

    const lock = this.checkInvoiceLockStatus(originalInvoice);
    // An administrator-issued or manager-approved grant is the only way past
    // the age lock. Cancelled invoices stay uneditable regardless.
    if (lock.isLocked && !payload.approval) {
      throw new Error(lock.lockReason || "Invoice is locked from editing");
    }

    if (payload.lines.length === 0) {
      throw new Error("Cannot save invoice with 0 items. Please cancel the bill instead.");
    }

    const now = Date.now();

    // The till prices the revision so the operator sees what it costs. The server re-prices the
    // same lines and its figures are the ones filed.
    const billingLines: BillingLineInput[] = payload.lines.map((l) => ({
      qty: l.qty,
      loose_qty: l.loose_qty,
      units_per_pack: resolveBatchUnitsPerPack(l.product, l.selectedBatch),
      unit_price: l.unit_price,
      mrp: l.product.mrp,
      discount_percent: l.discount_percent,
      discount_amount: l.discount_amount,
      gst_percent: l.product.gst_percent,
      rate_basis: l.rate_basis,
    }));

    // EXP-02: the income ledgers this bill already carries are part of what is being revised;
    // dropping them here would silently unbill money the customer was charged. The screen
    // hands over the rows as revised; only a caller that sends none reloads the store's ones.
    const revisionCharges =
      payload.charges ??
      chargesFromPayload(await this.getInvoiceChargeRows(serverInvoiceRef(originalInvoice)));

    // A revision has to be re-priced with the store's own GST profile. Hard-coding a mode here
    // silently re-bases every exclusive-mode bill to inclusive the moment a cashier edits it.
    const storeSettings = companySettingsService.getSettings();
    const totals: InvoiceTotals = calculateInvoiceTotals(billingLines, { type: "amount", value: 0 }, {
      companyTaxMode: storeSettings.tax_mode,
      storeState: storeSettings.state_code,
      gstType: storeSettings.gst_type,
      customerGstin: payload.customerGstin ?? originalInvoice.customer_gstin ?? null,
      placeOfSupply: originalInvoice.place_of_supply ?? null,
    }, false, true, undefined, undefined, undefined, revisionCharges);

    // ONL-001: the revised lines, ledgers and tender are filed by the server. The line shape is
    // the one a new bill posts, so the header can never be stored against lines with no split.
    const items = payload.lines.map((line) => ({
      product_id: line.product.id,
      product_name: line.product.name,
      hsn_code: line.product.hsn_sac_code || null,
      batch_id: line.selectedBatch.id,
      batch_no: line.selectedBatch.batch_no,
      expiry_date: line.selectedBatch.expiry_date,
      qty: line.qty,
      loose_qty: line.loose_qty,
      free_qty: Math.max(0, Number(line.free_qty) || 0),
      free_loose_qty: Math.max(0, Number(line.free_loose_qty) || 0),
      units_per_pack: resolveBatchUnitsPerPack(line.product, line.selectedBatch),
      unit_price: line.unit_price,
      mrp: line.product.mrp,
      discount_percent: line.discount_percent,
      discount_amount: line.discount_amount,
      gst_percent: line.product.gst_percent,
      rate_basis: line.rate_basis,
      taxable_amount: line.calculated.taxable_amount,
      cgst_amount: line.calculated.cgst_amount,
      sgst_amount: line.calculated.sgst_amount,
      igst_amount: line.calculated.igst_amount,
      cess_amount: line.calculated.cess_amount ?? 0,
      tax_amount: line.calculated.total_tax,
      total_amount: line.calculated.total_amount,
    }));

    // The edit screen charges one payable in one mode, so the money the counter took under the
    // old figures is superseded by the tender named here. Sending the charge list even when it is
    // empty is what removes a ledger the cashier deleted.
    const openTender = (originalInvoice.payments ?? []).filter((p) => p.status !== "refunded");
    const tenderMode =
      payload.paymentMode || openTender[0]?.payment_mode || originalInvoice.payment_mode || "Cash";

    const diff = this.computeDiff(originalItems, payload.lines);

    const document = await this.runInvoiceCommand(
      "invoice.revise",
      `inv_edit_${originalInvoice.external_id || originalInvoice.id}_${now}`,
      {
        id: serverInvoiceRef(originalInvoice),
        customer_name: payload.customerName || originalInvoice.customer_name,
        customer_phone: payload.customerPhone || originalInvoice.customer_phone,
        customer_gstin: payload.customerGstin ?? originalInvoice.customer_gstin ?? null,
        payment_mode: tenderMode,
        notes: payload.notes ?? originalInvoice.notes,
        // The trail is filed by the store, so the reason and the person at the keyboard are part
        // of the write rather than a note in the till's own book.
        reason: payload.reason || "Invoice revised from POS screen",
        operator: payload.operatorUser || undefined,
        grand_total: totals.grand_total,
        taxable_subtotal: totals.taxable_subtotal,
        tax_total: totals.total_tax,
        paid_amount: totals.grand_total,
        payments: totals.grand_total > 0 ? [{ mode: tenderMode, amount: totals.grand_total }] : [],
        approval_token: payload.approval?.token,
        items,
        charges: invoiceChargePayload(revisionCharges),
      }
    );

    return { success: true, invoiceId: String(document.id ?? serverInvoiceRef(originalInvoice)) };
  }

  /**
   * Cancel an invoice: the server restores the stock, reverses the money, keeps the number and
   * files the void against the approver's grant in the bill's own trail.
   */
  async cancelInvoice(
    invoiceId: string,
    reason: string,
    operatorUser = "Counter 01",
    approval?: InvoiceEditApproval
  ): Promise<{ success: boolean }> {
    if (!reason || !reason.trim()) {
      throw new Error("A cancellation reason is mandatory");
    }

    const existing = await this.getInvoiceWithDetails(invoiceId);
    if (!existing) {
      throw new Error(`Invoice ${invoiceId} not found`);
    }

    const { invoice } = existing;

    if (invoice.status === "cancelled") {
      throw new Error("Invoice is already cancelled");
    }

    const lock = this.checkInvoiceLockStatus(invoice);
    if (lock.isLocked && !approval) {
      throw new Error(lock.lockReason || "Invoice is locked from cancellation");
    }

    const now = Date.now();

    // ONL-001: the void is the server's — it restores the stock, refunds the tenders, gives the
    // customer's credit back and keeps the number the bill was filed under.
    await this.runInvoiceCommand("invoice.cancel", `inv_cnl_${invoice.external_id || invoice.id}_${now}`, {
      id: serverInvoiceRef(invoice),
      reason: reason.trim(),
      // G12: the server redeems this against the invoice; without it the void is refused.
      approval_token: approval?.token,
      operator: operatorUser || undefined,
    });

    return { success: true };
  }

  /**
   * Receive money against a bill. The store files the receipt: it numbers it, moves the customer's
   * balance and applies it to this bill, and the till reports back what that answer says rather
   * than its own arithmetic.
   *
   * A receipt is money in against a party account, so a walk-in bill — which has no account on the
   * store's book — cannot be settled this way. The counter takes that money in the tender screen.
   */
  async recordInvoiceReceipt(
    invoiceId: string,
    payment: PaymentTenderLine,
    operator = "Counter 01",
    counterId = "Counter 01"
  ): Promise<{ success: boolean; newPaidAmount: number; newStatus: string }> {
    const existing = await this.getInvoiceWithDetails(invoiceId);
    if (!existing) throw new Error("Invoice not found");
    const { invoice } = existing;

    const amt = Math.round(((Number(payment.amount) || 0) + Number.EPSILON) * 100) / 100;
    if (amt <= 0) throw new Error("Payment amount must be greater than zero");

    const customerId = Number(invoice.customer_id);
    if (!invoice.customer_id || !Number.isFinite(customerId) || customerId <= 0) {
      throw new Error(
        "This bill has no customer account on the store's book, so a receipt cannot be filed against it."
      );
    }

    const invoiceServerId = invoice.server_id ?? Number(invoice.id);
    if (!Number.isFinite(invoiceServerId) || invoiceServerId <= 0) {
      throw new Error("This bill is not on the store's book yet, so its receipt cannot be filed.");
    }

    const now = Date.now();
    const key = `inv_rcpt_${invoice.external_id || invoice.id}_${now}`;
    const payload: Record<string, unknown> = {
      external_id: key,
      customer_id: customerId,
      amount: amt,
      payment_mode: payment.mode || invoice.payment_mode || "Cash",
      reference_no: payment.reference_no?.trim() || undefined,
      notes: payment.notes || "Receipt against pending balance",
      payment_date: storeToday(companySettingsService.getSettings()),
      allocations: [{ invoice_id: invoiceServerId, amount: amt }],
    };

    let outcome: SaveOutcome;
    try {
      outcome = await writeResolver.run({ key, kind: "payment.customer", payload });
    } catch (error) {
      if (error instanceof SaveInProgressError) {
        throw new Error("A receipt is already being saved. Wait for the server's answer.");
      }
      throw error;
    }

    if (outcome.status !== "saved") {
      if (outcome.status === "not_saved") {
        const rule = parseBusinessRuleError(outcome.body ?? null);
        throw new Error(rule ? formatBusinessRuleError(rule) : outcome.reason || "The server refused the receipt.");
      }
      uncertainSavesStore.record({ key, kind: "payment.customer", payload }, outcome);
      throw new Error("The server never confirmed this receipt. Do not post it again — retry it from Failed saves.");
    }

    // The drawer re-reads the bill from the store, so the balance shown is the one the receipt
    // actually left behind. If that read fails the money is still filed, and the figures the
    // receipt carried are reported instead of pretending the receipt did not happen.
    try {
      const settled = await readInvoice(String(invoiceServerId), { timeoutMs: 8000 });

      return {
        success: true,
        newPaidAmount: settled.bill.paid_amount,
        newStatus: settled.bill.payment_status ?? "partially_paid",
      };
    } catch {
      const applied = ((outcome.document.raw as Record<string, any>)?.allocations ?? [])
        .filter((a: Record<string, any>) => Number(a?.document_id) === invoiceServerId)
        .reduce((sum: number, a: Record<string, any>) => sum + (Number(a?.amount) || 0), 0);
      const newPaid = Math.round(((invoice.paid_amount + applied) + Number.EPSILON) * 100) / 100;

      return {
        success: true,
        newPaidAmount: newPaid,
        newStatus: newPaid >= invoice.grand_total - 0.01 ? "paid" : "partially_paid",
      };
    }
  }

  /**
   * Check store rules for locking invoices:
   * 1. Already cancelled bills are locked
   * 2. Bills older than maxDays (default 30) are locked
   */
  checkInvoiceLockStatus(invoice: InvoiceRecord, maxDays = 30): { isLocked: boolean; lockReason?: string } {
    if (invoice.status === "cancelled") {
      return { isLocked: true, lockReason: "This invoice is cancelled and cannot be edited." };
    }

    const invDate = new Date(invoice.invoice_date);
    const now = new Date();
    const diffDays = Math.floor((now.getTime() - invDate.getTime()) / (1000 * 60 * 60 * 24));

    if (diffDays > maxDays) {
      return {
        isLocked: true,
        lockReason: `Invoice is ${diffDays} days old (exceeds ${maxDays}-day editing limit). Please issue a Sales Return / Credit Note instead.`,
      };
    }

    return { isLocked: false };
  }

  /**
   * Release the edit lock the counter holds on a bill. The lock is the store's and the counter is
   * its token, so the request names neither; a store that will not answer leaves the lock to expire.
   */
  async releaseInvoiceLock(invoiceId: string): Promise<boolean> {
    try {
      const res = await apiRequest<{ success?: boolean }>({
        method: "POST",
        path: `/api/invoices/${encodeURIComponent(invoiceId)}/unlock`,
        body: {},
        timeoutMs: 5000,
      });

      return res.status >= 200 && res.status < 300;
    } catch {
      return false;
    }
  }

}

export const invoiceManagementService = new InvoiceManagementService();
