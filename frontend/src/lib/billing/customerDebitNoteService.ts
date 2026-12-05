import { sqliteStorage } from "../db/sqliteStorage";
import { productsStore } from "../masters/productsStore";
import { partiesStore, type Customer } from "../masters/partiesStore";
import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { masterWriteKey } from "../data/serverMasters";
import type { SaveOutcome, ServerDocument } from "../data/types";
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";
import { connectionStore } from "../data/connectionStore";
import { onlineTransactionService } from "../sync/onlineTransactionService";
import { storeDeviceService } from "../auth/storeDeviceService";
import { companySettingsService } from "../settings/companySettingsService";
import { storeToday } from "../dateTimeUtils";
import { round2 } from "./billingCalculations";
import { calculateDocumentTaxes } from "../tax-engine/taxEngine";
import { documentPlaceOfSupply } from "../gst/stateCodes";
import { salesReturnService } from "./salesReturnService";
import type { InvoiceRecord, InvoiceItemRecord } from "../reports/reportEngine";

export type DebitNoteStatus =
  | "received"
  | "under_verification"
  | "approved"
  | "partially_approved"
  | "disputed"
  | "rejected"
  | "credit_note_issued"
  | "settled"
  | "cancelled";

export type AllocationStatus = "unallocated" | "partial" | "full" | "over" | "unmatched";
export type LineStatus = "pending" | "approved" | "disputed" | "rejected";
export type VarianceAction = "accept_customer" | "use_ours" | "reject";
export type ReturnReason = "expired" | "damaged" | "near_expiry" | "wrong_item" | "excess" | "customer_return" | "other";
export type ReturnCondition = "restock" | "damaged" | "quarantine" | "discard";
export type CreditNoteOption = "A" | "B"; // A: 1 Consolidated Credit Note, B: 1 per Invoice

/** The return door keeps the shelf decision in its own words: a damaged or thrown-away
 *  line is one action, and only `restock` puts units back where they can be sold. */
function toStockAction(condition: ReturnCondition): "restock" | "damaged_discard" | "quarantine" {
  if (condition === "quarantine") return "quarantine";
  return condition === "restock" ? "restock" : "damaged_discard";
}

export interface InvoiceAllocation {
  id: string;
  invoice_id: string;
  invoice_number: string;
  invoice_date: string;
  invoice_item_id?: string;
  product_id: string;
  product_name: string;
  batch_id: string;
  batch_no: string;
  expiry_date?: string;
  sold_qty: number;
  already_returned_qty: number;
  remaining_returnable_qty: number;
  return_qty: number;
  unit_price: number; // rate from original invoice
  discount_percent: number;
  discount_amount: number;
  gst_percent: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  taxable_amount: number;
  total_amount: number;
  condition: ReturnCondition;
  reason: ReturnReason;
  status: LineStatus;
  is_auto_suggested?: boolean;
  suggestion_method?: "exact_batch" | "rate_expiry" | "fifo";
  sec_34_warning?: string;
  period_locked?: boolean;
}

export interface DebitNoteLineInput {
  product_id: string;
  product_name: string;
  hsn_code?: string;
  batch_no?: string;
  expiry_date?: string;
  customer_qty: number;
  customer_unit_price: number;
  customer_gst_percent: number;
  customer_line_total?: number;
  allocations?: InvoiceAllocation[];
  variance_action?: VarianceAction;
  variance_reason?: string;
  line_status?: LineStatus;
  rejection_reason?: string;
}

export interface DebitNoteLine {
  id: string;
  line_no: number;
  product_id: string;
  product_name: string;
  hsn_code?: string;
  batch_no?: string;
  expiry_date?: string;
  customer_qty: number;
  customer_unit_price: number;
  customer_gst_percent: number;
  customer_line_total: number;
  allocations: InvoiceAllocation[];
  allocated_qty: number;
  allocation_status: AllocationStatus;
  our_line_total: number;
  line_variance: number;
  variance_action?: VarianceAction;
  variance_reason?: string;
  line_status: LineStatus;
  rejection_reason?: string;
}

export interface DebitNoteAuditEntry {
  timestamp: number;
  action: string;
  user: string;
  details?: string;
}

export interface DebitNoteSettlementAdjustment {
  invoice_id: string;
  invoice_number: string;
  adjusted_amount: number;
}

export interface DebitNoteSettlementRefund {
  mode: "Cash" | "Bank Transfer" | "UPI" | "Cheque";
  amount: number;
  reference?: string;
}

export interface DebitNoteSettlement {
  settlement_type: "credit_adjust" | "refund" | "advance" | "split";
  adjustments?: DebitNoteSettlementAdjustment[];
  refunds?: DebitNoteSettlementRefund[];
  advance_amount?: number;
  total_settled: number;
  settled_at: number;
}

export interface CustomerDebitNoteInput {
  debit_note_number: string;
  debit_note_date: string;
  received_date?: string;
  customer_id: string;
  customer_name?: string;
  customer_gstin?: string;
  customer_phone?: string;
  place_of_supply?: string;
  customer_dn_amount: number;
  credit_note_option?: CreditNoteOption;
  lines: DebitNoteLineInput[];
  attachment_uri?: string;
  attachment_name?: string;
  notes?: string;
}

export interface CustomerDebitNoteRecord {
  id: string;
  debit_note_number: string;
  debit_note_date: string;
  received_date: string;
  customer_id: string;
  customer_name: string;
  customer_gstin?: string;
  customer_phone?: string;
  place_of_supply?: string;
  customer_dn_amount: number;
  our_calculated_amount: number;
  variance: number; // customer_dn_amount - our_calculated_amount
  credit_note_option: CreditNoteOption;
  status: DebitNoteStatus;
  lines: DebitNoteLine[];
  credit_notes_issued: string[];
  settlement?: DebitNoteSettlement;
  attachment_uri?: string;
  attachment_name?: string;
  notes?: string;
  approval_notes?: string;
  approved_by?: string;
  approved_at?: number;
  cancelled_by?: string;
  cancellation_reason?: string;
  cancelled_at?: number;
  audit_log: DebitNoteAuditEntry[];
  created_at: number;
  updated_at: number;
}

export interface CreditNoteItem {
  id: string;
  credit_note_id: string;
  allocation_id: string;
  invoice_id: string;
  invoice_number: string;
  invoice_date: string;
  product_id: string;
  product_name: string;
  hsn_code?: string;
  batch_id: string;
  batch_no: string;
  expiry_date?: string;
  return_qty: number;
  unit_price: number;
  discount_percent: number;
  discount_amount: number;
  gst_percent: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  taxable_amount: number;
  total_amount: number;
  condition: ReturnCondition;
  reason: ReturnReason;
}

export interface CreditNoteRecord {
  id: string;
  credit_note_number: string;
  credit_note_date: string;
  credit_note_time: string;
  source_debit_note_id: string;
  source_debit_note_number: string;
  customer_id: string;
  customer_name: string;
  customer_phone?: string;
  customer_gstin?: string;
  place_of_supply: string;
  original_invoice_ids: string[];
  original_invoice_numbers: string[];
  invoice_references: Array<{ invoice_number: string; invoice_date?: string }>;
  lines: CreditNoteItem[];
  subtotal: number;
  discount_total: number;
  cgst_total: number;
  sgst_total: number;
  igst_total: number;
  tax_total: number;
  round_off: number;
  grand_total: number;
  refund_mode: string;
  refund_status: "paid" | "partial" | "unpaid" | "adjusted";
  status: "issued" | "cancelled";
  cancellation_reason?: string;
  cancelled_at?: number;
  notes?: string;
  created_at: number;
  updated_at: number;
}

export interface CustomerDebitNoteFilter {
  searchQuery?: string;
  customerId?: string;
  startDate?: string;
  endDate?: string;
  status?: string;
  varianceOnly?: boolean;
}

export interface AutoSuggestCandidate {
  invoice_id: string;
  invoice_number: string;
  invoice_date: string;
  item_id: string;
  product_id: string;
  product_name: string;
  batch_id: string;
  batch_no: string;
  expiry_date?: string;
  sold_qty: number;
  already_returned_qty: number;
  remaining_returnable_qty: number;
  unit_price: number;
  discount_percent: number;
  gst_percent: number;
  cess_percent?: number;
  place_of_supply?: string;
  store_state_code?: string;
  is_inter_state?: boolean;
  is_tax_inclusive?: boolean;
  sec_34_warning?: string;
}

/**
 * Computes the Indian Financial Year for a given date
 * E.g. 2026-06-15 -> 26-27
 */
export function getIndianFinancialYear(date: Date = new Date()): string {
  const month = date.getMonth() + 1;
  const year = date.getFullYear();
  const startYear = month >= 4 ? year : year - 1;
  const endYear = startYear + 1;
  const s = String(startYear).slice(-2);
  const e = String(endYear).slice(-2);
  return `${s}-${e}`;
}

/**
 * Checks if a given invoice date crosses the Section 34 GST time limit
 * Deadline: 30th November following the end of the FY of the invoice
 */
export function checkSec34TimeLimit(invoiceDateStr: string, creditNoteDateStr: string = storeToday(companySettingsService.getSettings())): {
  isExpired: boolean;
  deadlineDate: string;
  warning?: string;
} {
  const invDate = new Date(invoiceDateStr);
  const cnDate = new Date(creditNoteDateStr);

  const month = invDate.getMonth() + 1;
  const year = invDate.getFullYear();
  // Financial year end of invoice
  const fyEndYear = month >= 4 ? year + 1 : year;
  // Section 34 deadline: 30 Nov of that year
  const deadline = new Date(`${fyEndYear}-11-30T23:59:59`);
  const deadlineStr = `${fyEndYear}-11-30`;

  const isExpired = cnDate > deadline;
  let warning: string | undefined;
  if (isExpired) {
    warning = `Invoice date ${invoiceDateStr} crosses Section 34 GST deadline (${deadlineStr}). GST credit reversal may not be allowed on portal.`;
  }
  return { isExpired, deadlineDate: deadlineStr, warning };
}

export class CustomerDebitNoteService {
  /**
   * ONL-001: the customer debit note register lives on the server. A note is
   * registered there, verified there, and read back from there — the till's own
   * table is only the mirror the screen renders.
   */
  private async runRegisterCommand(
    kind: "customer_debit_note.create" | "customer_debit_note.update",
    key: string,
    payload: Record<string, unknown>,
  ): Promise<CustomerDebitNoteRecord> {
    let outcome: SaveOutcome;
    try {
      outcome = await writeResolver.run({ key, kind, payload });
    } catch (error) {
      if (error instanceof SaveInProgressError) {
        throw new Error("This debit note is already being saved. Wait for the server's answer.");
      }
      throw error;
    }

    if (outcome.status === "saved") return this.mirrorDebitNote(outcome.document);

    if (outcome.status === "not_saved") {
      const rule = parseBusinessRuleError(outcome.body ?? null);
      throw new Error(
        rule ? formatBusinessRuleError(rule) : (outcome.reason || "The server refused the debit note.")
      );
    }

    uncertainSavesStore.record({ key, kind, payload }, outcome);
    throw new Error(
      "The server never confirmed this debit note. Do not register it again — retry it from Failed saves."
    );
  }

  /** The server answer is already shaped like the till's record; it is stored verbatim. */
  private async mirrorDebitNote(document: ServerDocument): Promise<CustomerDebitNoteRecord> {
    const record = (document.raw ?? {}) as unknown as CustomerDebitNoteRecord;
    const id = String(record.id ?? document.id);

    const mirrored: CustomerDebitNoteRecord = {
      ...record,
      id,
      credit_notes_issued: Array.isArray(record.credit_notes_issued) ? record.credit_notes_issued : [],
      audit_log: Array.isArray(record.audit_log) ? record.audit_log : [],
      created_at: Number(record.created_at ?? Date.now()),
      updated_at: Number(record.updated_at ?? Date.now()),
    };

    await sqliteStorage.insertRecord("customer_debit_notes", id, mirrored as unknown as Record<string, unknown>);
    return mirrored;
  }

  /** Header + payload columns the register door recomputes, so the till never trusts its own maths. */
  private registerPayload(
    source: CustomerDebitNoteInput | CustomerDebitNoteRecord,
    options: { externalId?: string; status?: DebitNoteStatus } = {}
  ): Record<string, unknown> {
    return {
      ...(options.externalId ? { external_id: options.externalId } : {}),
      debit_note_number: source.debit_note_number,
      debit_note_date: source.debit_note_date,
      received_date: source.received_date,
      customer_id: source.customer_id,
      customer_name: source.customer_name,
      customer_gstin: source.customer_gstin,
      customer_phone: source.customer_phone,
      place_of_supply: source.place_of_supply,
      customer_dn_amount: source.customer_dn_amount,
      credit_note_option: source.credit_note_option,
      attachment_uri: source.attachment_uri,
      attachment_name: source.attachment_name,
      notes: source.notes,
      lines: source.lines,
      ...(options.status ? { status: options.status } : {}),
    };
  }

  /**
   * Gets total quantity already returned for an invoice line item across all sales returns and debit notes
   */
  async getAlreadyReturnedQtyForInvoiceLine(invoiceIdOrNumber: string, productId: string, batchNo: string): Promise<number> {
    let totalReturned = 0;

    // 1. From standard sales_returns
    const salesReturns = await sqliteStorage.findAll<{
      status: string;
      original_invoice_number?: string;
      original_invoice_id?: string;
      lines: Array<{ product_id: string; batch_no?: string; return_qty: number }>;
    }>("sales_returns");

    for (const ret of salesReturns) {
      if (ret.status === "cancelled") continue;
      if (ret.original_invoice_id === invoiceIdOrNumber || ret.original_invoice_number === invoiceIdOrNumber) {
        for (const item of ret.lines || []) {
          if (item.product_id === productId && (!batchNo || item.batch_no === batchNo)) {
            totalReturned += item.return_qty;
          }
        }
      }
    }

    // 2. From credit_notes issued
    const creditNotes = await sqliteStorage.findAll<CreditNoteRecord>("credit_notes");
    for (const cn of creditNotes) {
      if (cn.status === "cancelled") continue;
      if (cn.original_invoice_ids?.includes(invoiceIdOrNumber) || cn.original_invoice_numbers?.includes(invoiceIdOrNumber)) {
        for (const item of cn.lines || []) {
          if (
            (item.invoice_id === invoiceIdOrNumber || item.invoice_number === invoiceIdOrNumber) &&
            item.product_id === productId &&
            (!batchNo || item.batch_no === batchNo)
          ) {
            totalReturned += item.return_qty;
          }
        }
      }
    }

    return totalReturned;
  }

  /**
   * Find candidate invoice items for a customer and product for allocation
   */
  async findReturnableCandidates(
    customerId: string,
    productId: string,
    batchNo?: string
  ): Promise<AutoSuggestCandidate[]> {
    const allInvoices = await sqliteStorage.findAll<InvoiceRecord>("invoices");
    const allItems = await sqliteStorage.findAll<InvoiceItemRecord>("invoice_items");

    // Filter customer invoices (active, non-cancelled, not returns)
    const customerInvoices = allInvoices.filter(
      (inv) =>
        inv.customer_id === customerId &&
        inv.status !== "cancelled" &&
        inv.module_key !== "credit_note" &&
        inv.module_key !== "sales_return"
    );

    const candidates: AutoSuggestCandidate[] = [];

    for (const inv of customerInvoices) {
      const invItems = allItems.filter(
        (it) => it.invoice_id === inv.id && it.product_id === productId
      );

      for (const item of invItems) {
        const itemBatch = item.batch_no || "";
        const alreadyReturned = await this.getAlreadyReturnedQtyForInvoiceLine(inv.id, productId, itemBatch);
        const remainingReturnable = Math.max(0, item.qty - alreadyReturned);

        if (remainingReturnable > 0) {
          const sec34 = checkSec34TimeLimit(inv.invoice_date);
          const isInterState = inv.tax_type === "inter_state" || (inv.igst_total !== undefined && inv.igst_total > 0) || ((item.igst_amount !== undefined) && item.igst_amount > 0);
          candidates.push({
            invoice_id: inv.id,
            invoice_number: inv.invoice_number,
            invoice_date: inv.invoice_date,
            item_id: item.id,
            product_id: item.product_id,
            product_name: item.product_name,
            batch_id: (item as any).batch_id || "",
            batch_no: itemBatch,
            expiry_date: item.expiry_date,
            sold_qty: item.qty,
            already_returned_qty: alreadyReturned,
            remaining_returnable_qty: remainingReturnable,
            unit_price: item.unit_price,
            discount_percent: item.discount_percent || 0,
            gst_percent: item.gst_percent || 0,
            cess_percent: (item as any).cess_percent || 0,
            place_of_supply: inv.place_of_supply,
            store_state_code: (inv as any).store_state_code,
            is_inter_state: isInterState,
            is_tax_inclusive: (inv as any).is_tax_inclusive || false,
            sec_34_warning: sec34.warning,
          });
        }
      }
    }

    return candidates;
  }

  /**
   * Auto-suggests allocation across past sales invoices for a product line
   * Matching order:
   * 1. Exact batch match -> FIFO (oldest invoice first)
   * 2. Exact rate and expiry match -> FIFO
   * 3. Any available invoice with returnable qty (FIFO)
   */
  async autoSuggestAllocationsForLine(
    customerId: string,
    productId: string,
    batchNo: string | undefined,
    customerQty: number
  ): Promise<InvoiceAllocation[]> {
    const candidates = await this.findReturnableCandidates(customerId, productId, batchNo);
    if (candidates.length === 0) return [];

    // Prioritize candidates
    const exactBatchMatches = candidates.filter((c) => batchNo && c.batch_no.toLowerCase() === batchNo.toLowerCase());
    const nonBatchMatches = candidates.filter((c) => !batchNo || c.batch_no.toLowerCase() !== batchNo.toLowerCase());

    // Sort exact matches FIFO (oldest invoice date first)
    exactBatchMatches.sort((a, b) => a.invoice_date.localeCompare(b.invoice_date));
    nonBatchMatches.sort((a, b) => a.invoice_date.localeCompare(b.invoice_date));

    const sortedCandidates: Array<{ candidate: AutoSuggestCandidate; method: "exact_batch" | "fifo" }> = [
      ...exactBatchMatches.map((c) => ({ candidate: c, method: "exact_batch" as const })),
      ...nonBatchMatches.map((c) => ({ candidate: c, method: "fifo" as const })),
    ];

    let remainingNeeded = customerQty;
    const allocations: InvoiceAllocation[] = [];

    for (const { candidate, method } of sortedCandidates) {
      if (remainingNeeded <= 0) break;

      const returnQty = Math.min(remainingNeeded, candidate.remaining_returnable_qty);
      if (returnQty <= 0) continue;

      const alloc = this.calculateAllocationValues(candidate, returnQty, "restock", "customer_return");
      alloc.is_auto_suggested = true;
      alloc.suggestion_method = method;
      alloc.sec_34_warning = candidate.sec_34_warning;

      allocations.push(alloc);
      remainingNeeded -= returnQty;
    }

    return allocations;
  }

  /**
   * Calculates taxable, GST, and gross amount for an allocation based on original invoice pricing
   */
  calculateAllocationValues(
    candidate: AutoSuggestCandidate | {
      invoice_id: string;
      invoice_number: string;
      invoice_date: string;
      item_id?: string;
      product_id: string;
      product_name: string;
      batch_id: string;
      batch_no: string;
      expiry_date?: string;
      sold_qty: number;
      already_returned_qty: number;
      remaining_returnable_qty: number;
      unit_price: number;
      discount_percent: number;
      gst_percent: number;
      cess_percent?: number;
      place_of_supply?: string;
      store_state_code?: string;
      is_inter_state?: boolean;
      is_tax_inclusive?: boolean;
    },
    returnQty: number,
    condition: ReturnCondition = "restock",
    reason: ReturnReason = "customer_return"
  ): InvoiceAllocation {
    const isTaxInclusive = candidate.is_tax_inclusive || false;
    const storeState = candidate.store_state_code || companySettingsService.getSettings().state_code || "32";
    // TAX-03: a reversal follows its invoice; one that never stated it falls to the store's state.
    const placeOfSupply = candidate.place_of_supply || (candidate.is_inter_state ? "99-Other" : documentPlaceOfSupply(null, null, storeState));

    const taxResult = calculateDocumentTaxes({
      store_state: storeState,
      place_of_supply: placeOfSupply,
      default_tax_mode: isTaxInclusive ? "inclusive" : "exclusive",
      lines: [
        {
          line_id: "alloc_line",
          product_id: candidate.product_id,
          product_name: candidate.product_name,
          qty: returnQty,
          unit_price: candidate.unit_price,
          discount_percent: candidate.discount_percent || 0,
          gst_percent: candidate.gst_percent || 0,
          cess_percent: candidate.cess_percent || 0,
        },
      ],
    });

    const lineRes = taxResult.lines[0];

    return {
      id: `alloc_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      invoice_id: candidate.invoice_id,
      invoice_number: candidate.invoice_number,
      invoice_date: candidate.invoice_date,
      invoice_item_id: candidate.item_id,
      product_id: candidate.product_id,
      product_name: candidate.product_name,
      batch_id: candidate.batch_id,
      batch_no: candidate.batch_no,
      expiry_date: candidate.expiry_date,
      sold_qty: candidate.sold_qty,
      already_returned_qty: candidate.already_returned_qty,
      remaining_returnable_qty: candidate.remaining_returnable_qty,
      return_qty: returnQty,
      unit_price: candidate.unit_price,
      discount_percent: candidate.discount_percent,
      discount_amount: lineRes.line_discount,
      gst_percent: candidate.gst_percent,
      cgst_amount: lineRes.cgst_amount,
      sgst_amount: lineRes.sgst_amount,
      igst_amount: lineRes.igst_amount,
      taxable_amount: lineRes.taxable_amount,
      total_amount: lineRes.total_amount,
      condition,
      reason,
      status: "pending",
    };
  }

  /**
   * Helper to build and compute DebitNoteLine totals, status, and variance
   */
  processLineTotals(input: DebitNoteLineInput, index: number): DebitNoteLine {
    const customerQty = Number(input.customer_qty) || 0;
    const customerUnitPrice = Number(input.customer_unit_price) || 0;
    const customerGst = Number(input.customer_gst_percent) || 0;

    let customerLineTotal = input.customer_line_total;
    if (customerLineTotal === undefined || customerLineTotal === null) {
      const custTaxable = round2(customerQty * customerUnitPrice);
      const custTax = round2((custTaxable * customerGst) / 100);
      customerLineTotal = round2(custTaxable + custTax);
    }

    const allocations = input.allocations || [];
    let allocatedQty = 0;
    let ourLineTotal = 0;

    for (const alloc of allocations) {
      allocatedQty += alloc.return_qty;
      ourLineTotal = round2(ourLineTotal + alloc.total_amount);
    }

    let allocationStatus: AllocationStatus = "unallocated";
    if (allocations.length === 0) {
      allocationStatus = "unmatched";
    } else if (allocatedQty === customerQty) {
      allocationStatus = "full";
    } else if (allocatedQty > customerQty) {
      allocationStatus = "over";
    } else if (allocatedQty > 0) {
      allocationStatus = "partial";
    }

    const lineVariance = round2(customerLineTotal - ourLineTotal);

    return {
      id: `dnl_${Date.now()}_${index}_${Math.random().toString(16).slice(2, 6)}`,
      line_no: index + 1,
      product_id: input.product_id,
      product_name: input.product_name,
      hsn_code: input.hsn_code,
      batch_no: input.batch_no,
      expiry_date: input.expiry_date,
      customer_qty: customerQty,
      customer_unit_price: customerUnitPrice,
      customer_gst_percent: customerGst,
      customer_line_total: customerLineTotal,
      allocations,
      allocated_qty: allocatedQty,
      allocation_status: allocationStatus,
      our_line_total: ourLineTotal,
      line_variance: lineVariance,
      variance_action: input.variance_action,
      variance_reason: input.variance_reason,
      line_status: input.line_status || "pending",
      rejection_reason: input.rejection_reason,
    };
  }

  /**
   * Create a new Customer Debit Note record
   */
  async createDebitNote(input: CustomerDebitNoteInput): Promise<{
    success: boolean;
    debitNoteId: string;
    debitNoteNumber: string;
    variance: number;
  }> {
    if (!input.debit_note_number || !input.debit_note_number.trim()) {
      throw new Error("Customer Debit Note Number is required");
    }
    if (!input.customer_id) {
      throw new Error("Customer is required for customer debit note");
    }
    if (!input.lines || input.lines.length === 0) {
      throw new Error("At least one product line is required");
    }

    const customer = await partiesStore.getCustomerById(input.customer_id);
    const placeOfSupply = documentPlaceOfSupply(
      input.place_of_supply,
      customer?.gstin || input.customer_gstin,
      companySettingsService.getSettings().state_code
    );

    // The server owns the arithmetic and the duplicate check: it re-verifies every
    // allocation against this store's real invoices and refuses a note that names a
    // bill it does not have.
    const key = masterWriteKey("cdn");
    const record = await this.runRegisterCommand("customer_debit_note.create", key, {
      ...this.registerPayload(
        {
          ...input,
          debit_note_number: input.debit_note_number.trim(),
          received_date: input.received_date || storeToday(companySettingsService.getSettings()),
          customer_name: customer?.name || input.customer_name || "B2B Customer",
          customer_gstin: customer?.gstin || input.customer_gstin,
          customer_phone: customer?.phone || input.customer_phone,
          place_of_supply: placeOfSupply,
        },
        { externalId: key }
      ),
      lines: input.lines.map((line, index) => this.processLineTotals(line, index)),
    });

    return {
      success: true,
      debitNoteId: record.id,
      debitNoteNumber: record.debit_note_number,
      variance: record.variance,
    };
  }

  /**
   * Update debit note lines and allocations — the server re-verifies them and
   * writes the audit entry for the change.
   */
  async updateDebitNote(
    id: string,
    update: Partial<CustomerDebitNoteInput> & { status?: DebitNoteStatus; lines?: DebitNoteLineInput[] }
  ): Promise<CustomerDebitNoteRecord> {
    const existing = await sqliteStorage.findById<CustomerDebitNoteRecord>("customer_debit_notes", id);
    if (!existing) throw new Error("Customer Debit Note not found");
    if (existing.status === "credit_note_issued" || existing.status === "settled" || existing.status === "cancelled") {
      throw new Error(`Cannot modify debit note with status "${existing.status}"`);
    }

    const lines = update.lines
      ? update.lines.map((lInput, idx) => this.processLineTotals(lInput, idx))
      : existing.lines;

    const key = masterWriteKey(`cdn_${id}`);

    return this.runRegisterCommand("customer_debit_note.update", key, {
      id: existing.id,
      ...this.registerPayload(
        {
          ...existing,
          ...(update.customer_dn_amount !== undefined
            ? { customer_dn_amount: round2(update.customer_dn_amount) }
            : {}),
          ...(update.credit_note_option ? { credit_note_option: update.credit_note_option } : {}),
          ...(update.notes !== undefined ? { notes: update.notes } : {}),
          ...(update.attachment_uri !== undefined ? { attachment_uri: update.attachment_uri } : {}),
          ...(update.attachment_name !== undefined ? { attachment_name: update.attachment_name } : {}),
          ...(update.status ? { status: update.status } : {}),
        },
        { status: update.status }
      ),
      lines,
    });
  }

  /**
   * Approve or verify the customer debit note
   */
  async approveDebitNote(
    id: string,
    options: {
      lineDecisions?: Array<{ lineId: string; status: LineStatus; varianceAction?: VarianceAction; reason?: string }>;
      notes?: string;
      managerPin?: string;
      approvedBy?: string;
    }
  ): Promise<CustomerDebitNoteRecord> {
    const book = await sqliteStorage.findById<CustomerDebitNoteRecord>("customer_debit_notes", id);
    if (!book) throw new Error("Customer Debit Note not found");
    if (book.status === "credit_note_issued" || book.status === "settled" || book.status === "cancelled") {
      throw new Error(`Cannot modify debit note with status "${book.status}"`);
    }

    // A working copy: the verdict is decided here but only the server's answer is kept.
    const dn: CustomerDebitNoteRecord = { ...book, lines: book.lines.map((l) => ({ ...l, allocations: l.allocations.map((a) => ({ ...a })) })) };

    if (options.lineDecisions) {
      for (const dec of options.lineDecisions) {
        const line = dn.lines.find((l) => l.id === dec.lineId);
        if (line) {
          line.line_status = dec.status;
          if (dec.varianceAction) line.variance_action = dec.varianceAction;
          if (dec.reason) line.variance_reason = dec.reason;

          // Update allocation status accordingly
          for (const alloc of line.allocations) {
            alloc.status = dec.status;
          }
        }
      }
    } else {
      // Default: approve all lines that are allocated
      for (const line of dn.lines) {
        if (line.allocation_status === "full" || line.allocation_status === "partial") {
          line.line_status = "approved";
          for (const alloc of line.allocations) {
            alloc.status = "approved";
          }
        } else if (line.allocation_status === "unmatched") {
          line.line_status = "disputed";
        }
      }
    }

    const approvedLinesCount = dn.lines.filter((l) => l.line_status === "approved").length;
    const rejectedLinesCount = dn.lines.filter((l) => l.line_status === "rejected").length;
    const disputedLinesCount = dn.lines.filter((l) => l.line_status === "disputed").length;

    if (approvedLinesCount === dn.lines.length) {
      dn.status = "approved";
    } else if (approvedLinesCount > 0) {
      dn.status = "partially_approved";
    } else if (disputedLinesCount > 0) {
      dn.status = "disputed";
    } else if (rejectedLinesCount === dn.lines.length) {
      dn.status = "rejected";
    }

    dn.approval_notes = options.notes;

    // The server stamps who approved it and when, and writes the audit line.
    const key = masterWriteKey(`cdn_${dn.id}`);
    return this.runRegisterCommand("customer_debit_note.update", key, {
      id: dn.id,
      ...this.registerPayload(dn, { status: dn.status }),
      lines: dn.lines,
      approval_notes: options.notes ?? null,
    });
  }

  /**
   * Issue Credit Notes against the approved allocations of a Customer Debit Note
   * Option A: 1 Consolidated Credit Note listing all invoice allocations
   * Option B: 1 Credit Note per original Invoice
   */
  async issueCreditNotes(
    debitNoteId: string,
    options?: {
      creditNoteOption?: CreditNoteOption;
      creditNoteDate?: string;
      notes?: string;
    }
  ): Promise<{
    success: boolean;
    creditNotes: CreditNoteRecord[];
    totalCreditAmount: number;
  }> {
    const dn = await sqliteStorage.findById<CustomerDebitNoteRecord>("customer_debit_notes", debitNoteId);
    if (!dn) throw new Error("Customer Debit Note not found");

    if (dn.status !== "approved" && dn.status !== "partially_approved") {
      throw new Error(`Cannot issue Credit Note for Debit Note with status "${dn.status}". Please approve it first.`);
    }

    const opt = options?.creditNoteOption || dn.credit_note_option || "B";
    const now = Date.now();
    const cnDate = options?.creditNoteDate || storeToday(companySettingsService.getSettings());
    const cnTime = new Date().toTimeString().slice(0, 8);

    // Collect all approved allocations
    const approvedAllocations: InvoiceAllocation[] = [];
    for (const line of dn.lines) {
      if (line.line_status === "approved" || (!line.line_status && line.allocated_qty > 0)) {
        for (const alloc of line.allocations) {
          if (alloc.status === "approved" || !alloc.status) {
            approvedAllocations.push(alloc);
          }
        }
      }
    }

    if (approvedAllocations.length === 0) {
      throw new Error("No approved allocations found to issue Credit Notes.");
    }

    // Verify against over-returns
    for (const alloc of approvedAllocations) {
      const alreadyReturned = await this.getAlreadyReturnedQtyForInvoiceLine(
        alloc.invoice_id,
        alloc.product_id,
        alloc.batch_no
      );
      const available = alloc.sold_qty - alreadyReturned;
      if (alloc.return_qty > available) {
        throw new Error(
          `Cannot return ${alloc.return_qty} of ${alloc.product_name} on Invoice ${alloc.invoice_number}. Only ${available} available.`
        );
      }
    }

    // A credit note on the server reverses one bill, so the filing is always per
    // original invoice. Option A asked for a single consolidated note; the debit note
    // keeps the whole set together, and the printed note per bill is the server's.
    const filings: Array<{ invoiceId: string; invoiceNumber: string; allocations: InvoiceAllocation[] }> = [];
    const filingIndex = new Map<string, number>();
    for (const alloc of approvedAllocations) {
      const at = filingIndex.get(alloc.invoice_id);
      if (at === undefined) {
        filingIndex.set(alloc.invoice_id, filings.length);
        filings.push({ invoiceId: alloc.invoice_id, invoiceNumber: alloc.invoice_number, allocations: [alloc] });
      } else {
        filings[at].allocations.push(alloc);
      }
    }

    const createdCreditNotes: CreditNoteRecord[] = [];
    let totalCredit = 0;

    for (const filing of filings) {
      const noteNotes =
        options?.notes ||
        `Issued ${opt === "A" ? "consolidated " : ""}against Customer Debit Note #${dn.debit_note_number}`;

      // ONL-001: the sales-return door draws the note's number, decides which units go
      // back on the shelf and moves the customer's balance. The till keeps a mirror.
      const filed = await salesReturnService.createSalesReturn({
        original_invoice_id: filing.invoiceId,
        original_invoice_number: filing.invoiceNumber,
        original_invoice_date: filing.allocations[0]?.invoice_date,
        customer_id: dn.customer_id,
        customer_name: dn.customer_name,
        customer_phone: dn.customer_phone,
        customer_gstin: dn.customer_gstin,
        refund_mode: "Credit Adjust",
        notes: noteNotes,
        lines: filing.allocations.map((alloc) => ({
          product_id: alloc.product_id,
          product_name: alloc.product_name,
          batch_id: alloc.batch_id,
          batch_no: alloc.batch_no,
          expiry_date: alloc.expiry_date,
          sold_qty: alloc.sold_qty,
          return_qty: alloc.return_qty,
          unit_price: alloc.unit_price,
          discount_percent: alloc.discount_percent,
          gst_percent: alloc.gst_percent,
          reason: alloc.reason,
          condition: toStockAction(alloc.condition),
        })),
      });

      const filedRecord = await salesReturnService.getSalesReturnById(filed.returnId);
      const serverLines: any[] = filedRecord?.lines ?? [];

      const cnItems: CreditNoteItem[] = filing.allocations.map((alloc, idx) => {
        const line = serverLines[idx] ?? {};
        return {
          id: String(line.id ?? `${filed.returnId}_line_${idx}`),
          credit_note_id: filed.returnId,
          allocation_id: alloc.id,
          invoice_id: alloc.invoice_id,
          invoice_number: alloc.invoice_number,
          invoice_date: alloc.invoice_date,
          product_id: String(line.product_id ?? alloc.product_id),
          product_name: line.product_name ?? alloc.product_name,
          hsn_code: line.hsn_code,
          batch_id: alloc.batch_id,
          batch_no: line.batch_no ?? alloc.batch_no,
          expiry_date: line.expiry_date ?? alloc.expiry_date,
          return_qty: Number(line.return_qty ?? alloc.return_qty),
          unit_price: Number(line.unit_price ?? alloc.unit_price),
          discount_percent: Number(line.discount_percent ?? alloc.discount_percent),
          discount_amount: Number(line.discount_amount ?? alloc.discount_amount),
          gst_percent: Number(line.gst_percent ?? alloc.gst_percent),
          cgst_amount: Number(line.cgst_amount ?? alloc.cgst_amount),
          sgst_amount: Number(line.sgst_amount ?? alloc.sgst_amount),
          igst_amount: Number(line.igst_amount ?? alloc.igst_amount),
          taxable_amount: Number(line.taxable_amount ?? alloc.taxable_amount),
          total_amount: Number(line.total_amount ?? alloc.total_amount),
          condition: alloc.condition,
          reason: alloc.reason,
        };
      });

      const creditNote: CreditNoteRecord = {
        id: filed.returnId,
        credit_note_number: filed.returnNumber,
        credit_note_date: filedRecord?.return_date ?? cnDate,
        credit_note_time: filedRecord?.return_time ?? cnTime,
        source_debit_note_id: dn.id,
        source_debit_note_number: dn.debit_note_number,
        customer_id: dn.customer_id,
        customer_name: filedRecord?.customer_name ?? dn.customer_name,
        customer_phone: dn.customer_phone,
        customer_gstin: dn.customer_gstin,
        place_of_supply:
          dn.place_of_supply ||
          documentPlaceOfSupply(null, dn.customer_gstin, companySettingsService.getSettings().state_code),
        original_invoice_ids: [filing.invoiceId],
        original_invoice_numbers: [filing.invoiceNumber],
        invoice_references: filing.allocations.map((a) => ({
          invoice_number: a.invoice_number,
          invoice_date: a.invoice_date,
        })),
        lines: cnItems,
        subtotal: Number(filedRecord?.subtotal ?? 0),
        discount_total: Number(filedRecord?.discount_total ?? 0),
        cgst_total: Number(filedRecord?.cgst_total ?? 0),
        sgst_total: Number(filedRecord?.sgst_total ?? 0),
        igst_total: Number(filedRecord?.igst_total ?? 0),
        tax_total: Number(filedRecord?.tax_total ?? 0),
        round_off: Number(filedRecord?.round_off ?? 0),
        grand_total: Number(filedRecord?.grand_total ?? filed.grandTotal ?? 0),
        refund_mode: "Credit Adjust",
        refund_status: "adjusted",
        status: "issued",
        notes: noteNotes,
        created_at: now,
        updated_at: now,
      };

      await sqliteStorage.insertRecord(
        "credit_notes",
        creditNote.id,
        creditNote as unknown as Record<string, unknown>
      );
      totalCredit = round2(totalCredit + creditNote.grand_total);
      createdCreditNotes.push(creditNote);
    }

    // The register records the notes issued against it, numbered by the server.
    const key = masterWriteKey(`cdn_${dn.id}`);
    await this.runRegisterCommand("customer_debit_note.update", key, {
      id: dn.id,
      ...this.registerPayload(dn, { status: "credit_note_issued" }),
      lines: dn.lines,
      credit_notes_issued: createdCreditNotes.map((c) => c.id),
    });

    return {
      success: true,
      creditNotes: createdCreditNotes,
      totalCreditAmount: totalCredit,
    };
  }

  /**
   * Records settlement of the debit note / credit notes
   */
  async settleDebitNote(
    debitNoteId: string,
    settlement: DebitNoteSettlement
  ): Promise<CustomerDebitNoteRecord> {
    const dn = await sqliteStorage.findById<CustomerDebitNoteRecord>("customer_debit_notes", debitNoteId);
    if (!dn) throw new Error("Customer Debit Note not found");

    const key = masterWriteKey(`cdn_${dn.id}`);
    return this.runRegisterCommand("customer_debit_note.update", key, {
      id: dn.id,
      ...this.registerPayload(dn, { status: "settled" }),
      lines: dn.lines,
      settlement,
    });
  }

  /**
   * Voids an issued credit note. The note is a server sales return, so the door cancels
   * it — the shelf, the income ledgers and the customer's balance move there — and the
   * register keeps only that answer.
   */
  async cancelCreditNote(creditNoteId: string, reason: string): Promise<{ success: boolean }> {
    if (!reason || !reason.trim()) {
      throw new Error("Cancellation reason is required");
    }
    const cn = await sqliteStorage.findById<CreditNoteRecord>("credit_notes", creditNoteId);
    if (!cn) throw new Error("Credit Note not found");
    if (cn.status === "cancelled") throw new Error("Credit note is already cancelled");

    await salesReturnService.cancelSalesReturn(creditNoteId, reason.trim());

    const now = Date.now();
    const cancelled: CreditNoteRecord = {
      ...cn,
      status: "cancelled",
      cancellation_reason: reason.trim(),
      cancelled_at: now,
      updated_at: now,
    };
    await sqliteStorage.insertRecord("credit_notes", cancelled.id, cancelled as unknown as Record<string, unknown>);

    return { success: true };
  }

  /**
   * The register as the server holds it, cached into the till's own table so the
   * screen still shows the notes when the link drops.
   */
  async getServerDebitNotes(filter?: CustomerDebitNoteFilter): Promise<CustomerDebitNoteRecord[]> {
    if (connectionStore.serverActionsBlocked()) return [];

    const baseUrl = onlineTransactionService.getEffectiveBaseUrl();
    const deviceHeaders = await storeDeviceService.getDeviceAuthHeaders();
    const params = new URLSearchParams();
    if (filter?.status && filter.status !== "all") params.set("status", filter.status);
    if (filter?.customerId) params.set("customer_id", filter.customerId);
    if (filter?.searchQuery?.trim()) params.set("search", filter.searchQuery.trim());
    const query = params.toString();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);

    try {
      const res = await fetch(`${baseUrl}/api/customer-debit-notes${query ? `?${query}` : ""}`, {
        headers: { Accept: "application/json", ...deviceHeaders },
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) return [];
      const json = await res.json();
      const rows = Array.isArray(json?.debit_notes) ? json.debit_notes : [];
      const notes = rows
        .map((row: any) => this.mapServerDebitNote(row))
        .filter(Boolean) as CustomerDebitNoteRecord[];

      for (const note of notes) {
        await sqliteStorage.insertRecord(
          "customer_debit_notes",
          note.id,
          note as unknown as Record<string, unknown>
        );
      }

      return notes;
    } catch (_) {
      // A server that will not answer must not empty the register; the mirror stays.
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  private mapServerDebitNote(row: any): CustomerDebitNoteRecord | null {
    if (!row || row.id == null) return null;

    return {
      ...(row as CustomerDebitNoteRecord),
      id: String(row.id),
      customer_id: row.customer_id != null ? String(row.customer_id) : "",
      debit_note_number: String(row.debit_note_number ?? ""),
      debit_note_date: String(row.debit_note_date ?? "").slice(0, 10),
      received_date: String(row.received_date ?? "").slice(0, 10),
      customer_dn_amount: Number(row.customer_dn_amount ?? 0),
      our_calculated_amount: Number(row.our_calculated_amount ?? 0),
      variance: Number(row.variance ?? 0),
      credit_note_option: row.credit_note_option === "A" ? "A" : "B",
      lines: Array.isArray(row.lines) ? row.lines : [],
      credit_notes_issued: Array.isArray(row.credit_notes_issued) ? row.credit_notes_issued : [],
      audit_log: Array.isArray(row.audit_log) ? row.audit_log : [],
      created_at: Number(row.created_at ?? 0),
      updated_at: Number(row.updated_at ?? 0),
    };
  }

  /**
   * Get all Debit Notes with optional filter
   */
  async getDebitNotes(filter?: CustomerDebitNoteFilter): Promise<CustomerDebitNoteRecord[]> {
    const fromServer = await this.getServerDebitNotes(filter);
    const all = fromServer.length
      ? fromServer
      : await sqliteStorage.findAll<CustomerDebitNoteRecord>("customer_debit_notes");
    let results = all.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));

    if (!filter) return results;

    if (filter.customerId) {
      results = results.filter((d) => d.customer_id === filter.customerId);
    }
    if (filter.startDate) {
      results = results.filter((d) => d.debit_note_date >= filter.startDate!);
    }
    if (filter.endDate) {
      results = results.filter((d) => d.debit_note_date <= filter.endDate!);
    }
    if (filter.status && filter.status !== "all") {
      results = results.filter((d) => d.status === filter.status);
    }
    if (filter.varianceOnly) {
      results = results.filter((d) => Math.abs(d.variance) > 0.01);
    }
    if (filter.searchQuery && filter.searchQuery.trim()) {
      const q = filter.searchQuery.trim().toLowerCase();
      results = results.filter((d) => {
        const dnMatch = d.debit_note_number.toLowerCase().includes(q);
        const custMatch = d.customer_name.toLowerCase().includes(q);
        const gstinMatch = d.customer_gstin?.toLowerCase().includes(q);
        const phoneMatch = d.customer_phone?.includes(q);
        const itemMatch = d.lines?.some((l) => l.product_name.toLowerCase().includes(q));
        return dnMatch || custMatch || gstinMatch || phoneMatch || itemMatch;
      });
    }

    return results;
  }

  async getDebitNoteById(id: string): Promise<CustomerDebitNoteRecord | null> {
    return await sqliteStorage.findById<CustomerDebitNoteRecord>("customer_debit_notes", id);
  }

  async getCreditNotes(filter?: { customerId?: string; startDate?: string; endDate?: string }): Promise<CreditNoteRecord[]> {
    const all = await sqliteStorage.findAll<CreditNoteRecord>("credit_notes");
    let results = all.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));

    if (filter?.customerId) {
      results = results.filter((c) => c.customer_id === filter.customerId);
    }
    if (filter?.startDate) {
      results = results.filter((c) => c.credit_note_date >= filter.startDate!);
    }
    if (filter?.endDate) {
      results = results.filter((c) => c.credit_note_date <= filter.endDate!);
    }
    return results;
  }

  async getCreditNoteById(id: string): Promise<CreditNoteRecord | null> {
    return await sqliteStorage.findById<CreditNoteRecord>("credit_notes", id);
  }

  /**
   * Generates the "Debit Notes Received" report with ageing analysis
   */
  async getDebitNotesReport(filter?: { startDate?: string; endDate?: string; customerId?: string }): Promise<{
    entries: Array<{
      debit_note_number: string;
      debit_note_date: string;
      received_date: string;
      customer_name: string;
      customer_gstin?: string;
      customer_dn_amount: number;
      our_calculated_amount: number;
      variance: number;
      status: DebitNoteStatus;
      credit_note_numbers: string[];
      ageing_days: number;
      is_delayed_verification: boolean;
    }>;
    totals: {
      total_dn_amount: number;
      total_our_amount: number;
      total_variance: number;
      pending_count: number;
      settled_count: number;
    };
  }> {
    const allDns = await this.getDebitNotes(filter);
    const allCns = await this.getCreditNotes();

    const now = Date.now();
    const msPerDay = 24 * 60 * 60 * 1000;

    let totalDns = 0;
    let totalOurs = 0;
    let totalVar = 0;
    let pendingCount = 0;
    let settledCount = 0;

    const entries = allDns.map((dn) => {
      const recDate = new Date(dn.received_date || dn.debit_note_date).getTime();
      const ageingDays = Math.max(0, Math.floor((now - recDate) / msPerDay));
      const isDelayed = (dn.status === "received" || dn.status === "under_verification") && ageingDays > 7;

      const linkedCns = allCns
        .filter((cn) => dn.credit_notes_issued?.includes(cn.id) || cn.source_debit_note_id === dn.id)
        .map((cn) => cn.credit_note_number);

      totalDns = round2(totalDns + dn.customer_dn_amount);
      totalOurs = round2(totalOurs + dn.our_calculated_amount);
      totalVar = round2(totalVar + dn.variance);

      if (dn.status === "received" || dn.status === "under_verification") pendingCount++;
      if (dn.status === "settled") settledCount++;

      return {
        debit_note_number: dn.debit_note_number,
        debit_note_date: dn.debit_note_date,
        received_date: dn.received_date,
        customer_name: dn.customer_name,
        customer_gstin: dn.customer_gstin,
        customer_dn_amount: dn.customer_dn_amount,
        our_calculated_amount: dn.our_calculated_amount,
        variance: dn.variance,
        status: dn.status,
        credit_note_numbers: linkedCns,
        ageing_days: ageingDays,
        is_delayed_verification: isDelayed,
      };
    });

    return {
      entries,
      totals: {
        total_dn_amount: totalDns,
        total_our_amount: totalOurs,
        total_variance: totalVar,
        pending_count: pendingCount,
        settled_count: settledCount,
      },
    };
  }
}

export const customerDebitNoteService = new CustomerDebitNoteService();
