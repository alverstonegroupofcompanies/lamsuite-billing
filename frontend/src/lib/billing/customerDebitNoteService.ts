import { partiesStore } from "../masters/partiesStore";
import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { masterWriteKey } from "../data/serverMasters";
import { listDebitNotes, readDebitNote } from "../data/serverDebitNotes";
import { listPartyBills } from "../data/serverInvoice";
import type { SaveOutcome, ServerDocument } from "../data/types";
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";
import { companySettingsService } from "../settings/companySettingsService";
import { storeToday } from "../dateTimeUtils";
import { round2 } from "./billingCalculations";
import { calculateDocumentTaxes } from "../tax-engine/taxEngine";
import { documentPlaceOfSupply } from "../gst/stateCodes";
import { salesReturnService, type SalesReturnRecord } from "./salesReturnService";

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
  /** Units in one of the bill line\'s packs; quantities here are counted in those packs. */
  units_per_pack?: number;
  already_returned_qty: number;
  remaining_returnable_qty: number;
  return_qty: number;
  /** Tablets on top of the whole packs in each quantity above. */
  sold_loose_qty?: number;
  already_returned_loose_qty?: number;
  remaining_returnable_loose_qty?: number;
  return_loose_qty?: number;
  /** How the bill priced the line, so a changed quantity is priced the same way. */
  rate_basis?: string;
  is_tax_inclusive?: boolean;
  is_inter_state?: boolean;
  place_of_supply?: string;
  cess_percent?: number;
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
  customer_loose_qty?: number;
  units_per_pack?: number;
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
  customer_loose_qty?: number;
  units_per_pack?: number;
  customer_unit_price: number;
  customer_gst_percent: number;
  customer_line_total: number;
  allocations: InvoiceAllocation[];
  allocated_qty: number;
  allocated_loose_qty?: number;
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
  loose_qty?: number;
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
  /** Units in one of the bill line\'s packs; quantities here are counted in those packs. */
  units_per_pack?: number;
  already_returned_qty: number;
  remaining_returnable_qty: number;
  sold_loose_qty?: number;
  already_returned_loose_qty?: number;
  remaining_returnable_loose_qty?: number;
  rate_basis?: string;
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
 * The store's reason, when it filed one under a field rather than as a business rule. A refused
 * allocation comes back as a Laravel field validation, whose top-level message says nothing the
 * cashier can act on while the bill it named rides in `errors`.
 */
function refusalDetail(body?: Record<string, unknown> | null): string | null {
  const errors = body?.errors;
  if (typeof errors !== "object" || errors === null) return null;

  for (const lines of Object.values(errors as Record<string, unknown>)) {
    const first = Array.isArray(lines) ? lines[0] : lines;
    if (typeof first === "string" && first.trim() !== "") return first;
  }

  return null;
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

const baseUnitsOf = (qty?: number, loose?: number, unitsPerPack?: number) =>
  (Number(qty) || 0) * Math.max(1, Number(unitsPerPack) || 1) + (Number(loose) || 0);

/** A count of tablets as whole packs and what is left over. */
export function splitUnits(units: number, unitsPerPack?: number): { qty: number; loose: number } {
  const upp = Math.max(1, Number(unitsPerPack) || 1);
  const qty = Math.floor(units / upp);
  return { qty, loose: Math.round((units - qty * upp) * 100) / 100 };
}

/** "2", or "2 + 5 loose". */
export function formatPackQty(qty?: number, loose?: number): string {
  return Number(loose) > 0 ? `${Number(qty) || 0} + ${loose} loose` : String(Number(qty) || 0);
}

export function isLineTaxInclusive(line: {
  qty: number;
  loose_qty?: number;
  units_per_pack?: number;
  rate_basis?: string;
  unit_price: number;
  discount_percent?: number;
  gst_percent?: number;
  total_amount: number;
}): boolean {
  const upp = Math.max(1, Number(line.units_per_pack) || 1);
  const priced =
    line.rate_basis === "loose_rate"
      ? baseUnitsOf(line.qty, line.loose_qty, upp)
      : (Number(line.qty) || 0) + (Number(line.loose_qty) || 0) / upp;
  const gross = priced * line.unit_price * (1 - (line.discount_percent || 0) / 100);
  const gst = line.gst_percent || 0;
  return gst > 0 && gross > 0 && line.total_amount < gross * (1 + gst / 200);
}

export class CustomerDebitNoteService {
  /**
   * ONL-001: the customer debit note register lives on the server. A note is registered there,
   * verified there, and read back from there. T3.3 removed the last of it: the till kept its own
   * book of the notes, so one registered at another counter was invisible here while a note this
   * device wrote could outlive the store's refusal of it.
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

    if (outcome.status === "saved") return this.asDebitNote(outcome.document);

    if (outcome.status === "not_saved") {
      const rule = parseBusinessRuleError(outcome.body ?? null);
      throw new Error(
        rule
          ? formatBusinessRuleError(rule)
          : (refusalDetail(outcome.body) ?? outcome.reason ?? "The server refused the debit note.")
      );
    }

    uncertainSavesStore.record({ key, kind, payload }, outcome);
    throw new Error(
      "The server never confirmed this debit note. Do not register it again — retry it from Failed saves."
    );
  }

  /** The server answer is already shaped like the till's record; it is held in memory, not copied. */
  private asDebitNote(document: ServerDocument): CustomerDebitNoteRecord {
    const record = (document.raw ?? {}) as unknown as CustomerDebitNoteRecord;
    const id = String(record.id ?? document.id);

    return {
      ...record,
      id,
      credit_notes_issued: Array.isArray(record.credit_notes_issued) ? record.credit_notes_issued : [],
      audit_log: Array.isArray(record.audit_log) ? record.audit_log : [],
      created_at: Number(record.created_at ?? Date.now()),
      updated_at: Number(record.updated_at ?? Date.now()),
    };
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
   * What the store has already given back on one line of a bill. The store's credit notes are the
   * only record of it, so a return raised at another counter or in the panel reduces this number the
   * same as one raised here. A store that will not answer throws — the screen must not price a note
   * off a guess.
   */
  async getAlreadyReturnedQtyForInvoiceLine(
    invoiceNumber: string,
    productId: string,
    batchNo: string,
    unitsPerPack = 1
  ): Promise<number> {
    if (!invoiceNumber) return 0;
    let totalReturned = 0;

    for (const note of await salesReturnService.getReturnsForInvoice(invoiceNumber)) {
      for (const item of note.lines) {
        if (item.product_id === productId && (!batchNo || item.batch_no === batchNo)) {
          totalReturned += baseUnitsOf(item.return_qty, item.loose_qty, item.units_per_pack);
        }
      }
    }

    return totalReturned / Math.max(1, unitsPerPack);
  }

  /**
   * Find candidate invoice items for a customer and product for allocation — the party's own bills,
   * straight off the store's book with the lines they were sold on.
   */
  async findReturnableCandidates(
    customerId: string,
    productId: string,
    batchNo?: string
  ): Promise<AutoSuggestCandidate[]> {
    const bills = await listPartyBills(customerId, { module: "invoices" });
    const candidates: AutoSuggestCandidate[] = [];

    for (const inv of bills) {
      if (inv.status === "cancelled") continue;
      const invItems = inv.lines.filter((item) => String(item.product_id) === String(productId));
      if (invItems.length === 0) continue;

      // The store's notes against this bill are read once and grouped by batch, which is the unit an
      // allocation is typed in.
      const returnedByBatch = new Map<string, number>();
      for (const note of await salesReturnService.getReturnsForInvoice(inv.invoice_number)) {
        for (const line of note.lines) {
          if (String(line.product_id) !== String(productId)) continue;
          const key = line.batch_no || "";
          returnedByBatch.set(
            key,
            (returnedByBatch.get(key) ?? 0) + baseUnitsOf(line.return_qty, line.loose_qty, line.units_per_pack)
          );
        }
      }

      for (const item of invItems) {
        const itemBatch = item.batch_no || "";
        // Notes and the bill may count in different units (tablets against strips).
        const unitsPerPack = Math.max(1, item.units_per_pack || 1);
        const returnedUnits = returnedByBatch.get(itemBatch) ?? 0;
        const remainingUnits = Math.max(0, baseUnitsOf(item.qty, item.loose_qty, unitsPerPack) - returnedUnits);
        const returned = splitUnits(returnedUnits, unitsPerPack);
        const remaining = splitUnits(remainingUnits, unitsPerPack);

        if (remainingUnits > 0) {
          const sec34 = checkSec34TimeLimit(inv.invoice_date);
          const isInterState = inv.tax_type === "inter_state" || (inv.igst_total !== undefined && inv.igst_total > 0) || (item.igst_amount > 0);
          candidates.push({
            invoice_id: inv.id,
            invoice_number: inv.invoice_number,
            invoice_date: inv.invoice_date,
            item_id: item.id,
            product_id: item.product_id,
            product_name: item.product_name,
            batch_id: "",
            batch_no: itemBatch,
            expiry_date: item.expiry_date ?? undefined,
            sold_qty: item.qty,
            units_per_pack: unitsPerPack,
            sold_loose_qty: item.loose_qty || 0,
            already_returned_qty: returned.qty,
            already_returned_loose_qty: returned.loose,
            remaining_returnable_qty: remaining.qty,
            remaining_returnable_loose_qty: remaining.loose,
            rate_basis: item.rate_basis || undefined,
            unit_price: item.unit_price,
            discount_percent: item.discount_percent || 0,
            gst_percent: item.gst_percent || 0,
            cess_percent: item.cess_percent || 0,
            place_of_supply: inv.place_of_supply,
            is_inter_state: isInterState,
            // The bill does not say how it was priced, its own line does: a total that stayed at
            // quantity x rate had the GST inside it.
            is_tax_inclusive: isLineTaxInclusive(item),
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
    customerQty: number,
    customerLooseQty = 0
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

    let neededPacks = customerQty;
    let neededLoose = customerLooseQty;
    const allocations: InvoiceAllocation[] = [];

    for (const { candidate, method } of sortedCandidates) {
      const upp = Math.max(1, candidate.units_per_pack || 1);
      // The customer's packs are counted in this bill's pack size.
      const needed = neededPacks * upp + neededLoose;
      if (needed <= 0) break;

      const available = baseUnitsOf(candidate.remaining_returnable_qty, candidate.remaining_returnable_loose_qty, upp);
      const taken = Math.min(needed, available);
      if (taken <= 0) continue;

      const { qty, loose } = splitUnits(taken, upp);
      const alloc = this.calculateAllocationValues(candidate, qty, "restock", "customer_return", loose);
      alloc.is_auto_suggested = true;
      alloc.suggestion_method = method;
      alloc.sec_34_warning = candidate.sec_34_warning;

      allocations.push(alloc);
      const packsUsed = Math.min(qty, neededPacks);
      neededPacks -= packsUsed;
      neededLoose -= taken - packsUsed * upp;
      // Loose tablets taken out of a pack that was still wanted leave the rest of it wanted.
      while (neededLoose < 0 && neededPacks > 0) {
        neededPacks -= 1;
        neededLoose += upp;
      }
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
      units_per_pack?: number;
      already_returned_qty: number;
      remaining_returnable_qty: number;
      sold_loose_qty?: number;
      already_returned_loose_qty?: number;
      remaining_returnable_loose_qty?: number;
      rate_basis?: string;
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
    reason: ReturnReason = "customer_return",
    returnLooseQty = 0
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
          loose_qty: returnLooseQty,
          units_per_pack: candidate.units_per_pack,
          ...(candidate.rate_basis === "loose_rate"
            ? { rate_basis: "loose_rate" as const, is_tax_inclusive: isTaxInclusive }
            : {}),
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
      units_per_pack: candidate.units_per_pack,
      already_returned_qty: candidate.already_returned_qty,
      remaining_returnable_qty: candidate.remaining_returnable_qty,
      return_qty: returnQty,
      sold_loose_qty: candidate.sold_loose_qty || 0,
      already_returned_loose_qty: candidate.already_returned_loose_qty || 0,
      remaining_returnable_loose_qty: candidate.remaining_returnable_loose_qty || 0,
      return_loose_qty: returnLooseQty,
      rate_basis: candidate.rate_basis,
      is_tax_inclusive: isTaxInclusive,
      is_inter_state: candidate.is_inter_state,
      place_of_supply: candidate.place_of_supply,
      cess_percent: candidate.cess_percent,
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
   * The same allocation for a different quantity, held to what the bill line still has to give.
   */
  repriceAllocation(alloc: InvoiceAllocation, qty: number, looseQty: number): InvoiceAllocation {
    const upp = Math.max(1, alloc.units_per_pack || 1);
    const limit = baseUnitsOf(alloc.remaining_returnable_qty, alloc.remaining_returnable_loose_qty, upp);
    let packs = Math.max(0, Math.floor(qty) || 0);
    let loose = Math.max(0, Math.floor(looseQty) || 0);
    if (packs * upp + loose > limit) ({ qty: packs, loose } = splitUnits(limit, upp));

    // Allocations filed before the pricing was recorded show it in their own total.
    const inclusive =
      alloc.is_tax_inclusive ??
      isLineTaxInclusive({
        ...alloc,
        qty: alloc.return_qty,
        loose_qty: alloc.return_loose_qty,
      });
    const priced = this.calculateAllocationValues(
      { ...alloc, is_tax_inclusive: inclusive },
      packs,
      alloc.condition,
      alloc.reason,
      loose
    );

    return {
      ...priced,
      id: alloc.id,
      status: alloc.status,
      is_auto_suggested: alloc.is_auto_suggested,
      suggestion_method: alloc.suggestion_method,
      sec_34_warning: alloc.sec_34_warning,
    };
  }

  /**
   * Helper to build and compute DebitNoteLine totals, status, and variance
   */
  processLineTotals(input: DebitNoteLineInput, index: number): DebitNoteLine {
    const customerQty = Number(input.customer_qty) || 0;
    const customerUnitPrice = Number(input.customer_unit_price) || 0;
    const customerGst = Number(input.customer_gst_percent) || 0;
    const customerLooseQty = Number(input.customer_loose_qty) || 0;
    const unitsPerPack = Math.max(1, input.units_per_pack || input.allocations?.[0]?.units_per_pack || 1);

    let customerLineTotal = input.customer_line_total;
    if (customerLineTotal === undefined || customerLineTotal === null) {
      const custTaxable = round2((customerQty + customerLooseQty / unitsPerPack) * customerUnitPrice);
      // A store whose rates include GST has it inside the customer's rate already.
      const custTax =
        companySettingsService.getSettings().tax_mode === "inclusive" ? 0 : round2((custTaxable * customerGst) / 100);
      customerLineTotal = round2(custTaxable + custTax);
    }

    const allocations = input.allocations || [];
    let allocatedQty = 0;
    let allocatedLooseQty = 0;
    let allocatedUnits = 0;
    let ourLineTotal = 0;

    for (const alloc of allocations) {
      allocatedQty += alloc.return_qty;
      allocatedLooseQty += alloc.return_loose_qty || 0;
      allocatedUnits += baseUnitsOf(alloc.return_qty, alloc.return_loose_qty, alloc.units_per_pack || unitsPerPack);
      ourLineTotal = round2(ourLineTotal + alloc.total_amount);
    }

    let allocationStatus: AllocationStatus = "unallocated";
    if (allocations.length === 0) {
      allocationStatus = "unmatched";
    } else if (allocatedUnits === customerQty * unitsPerPack + customerLooseQty) {
      allocationStatus = "full";
    } else if (allocatedUnits > customerQty * unitsPerPack + customerLooseQty) {
      allocationStatus = "over";
    } else if (allocatedUnits > 0) {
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
      customer_loose_qty: customerLooseQty,
      units_per_pack: unitsPerPack,
      customer_unit_price: customerUnitPrice,
      customer_gst_percent: customerGst,
      customer_line_total: customerLineTotal,
      allocations,
      allocated_qty: allocatedQty,
      allocated_loose_qty: allocatedLooseQty,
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
    const existing = await this.getDebitNoteById(id);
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
    const book = await this.getDebitNoteById(id);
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
    const dn = await this.getDebitNoteById(debitNoteId);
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
      if (line.line_status === "approved" || (!line.line_status && (line.allocated_qty > 0 || (line.allocated_loose_qty || 0) > 0))) {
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

    // Verify against over-returns. The store's notes name the bill they credit by its number, which
    // is the durable name — the row id only means something inside the store that issued it.
    for (const alloc of approvedAllocations) {
      const alreadyReturned = await this.getAlreadyReturnedQtyForInvoiceLine(
        alloc.invoice_number,
        alloc.product_id,
        alloc.batch_no,
        alloc.units_per_pack
      );
      const upp = Math.max(1, alloc.units_per_pack || 1);
      const available = Math.round(baseUnitsOf(alloc.sold_qty, alloc.sold_loose_qty, upp) - alreadyReturned * upp);
      if (baseUnitsOf(alloc.return_qty, alloc.return_loose_qty, upp) > available) {
        const left = splitUnits(Math.max(0, available), upp);
        throw new Error(
          `Cannot return ${formatPackQty(alloc.return_qty, alloc.return_loose_qty)} of ${alloc.product_name} on Invoice ${alloc.invoice_number}. Only ${formatPackQty(left.qty, left.loose)} available.`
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
      // back on the shelf and moves the customer's balance. The till keeps no copy of the note —
      // what it holds is the answer it files back against the register.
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
          loose_qty: alloc.return_loose_qty || 0,
          units_per_pack: alloc.units_per_pack || 1,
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
          loose_qty: Number(line.loose_qty ?? alloc.return_loose_qty ?? 0),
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
    const dn = await this.getDebitNoteById(debitNoteId);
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
    const cn = await this.getCreditNoteById(creditNoteId);
    if (!cn) throw new Error("Credit Note not found");
    if (cn.status === "cancelled") throw new Error("Credit note is already cancelled");

    // The void is the store's write; there is no device copy of the note left to mark cancelled.
    await salesReturnService.cancelSalesReturn(creditNoteId, reason.trim());

    return { success: true };
  }

  /**
   * The register as the store holds it. A store that will not answer is a failed list rather than a
   * cached one — the screen says so instead of showing notes the store may never have taken.
   */
  async getServerDebitNotes(filter?: CustomerDebitNoteFilter): Promise<CustomerDebitNoteRecord[]> {
    const rows = await listDebitNotes({
      status: filter?.status,
      customerId: filter?.customerId,
      search: filter?.searchQuery,
    });

    return rows
      .map((row) => this.mapServerDebitNote(row))
      .filter(Boolean) as CustomerDebitNoteRecord[];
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
   * Get all Debit Notes with optional filter. The store answers status, party and search; the
   * cashier's date window and the variance switch are narrowed here, on the store's own figures.
   */
  async getDebitNotes(filter?: CustomerDebitNoteFilter): Promise<CustomerDebitNoteRecord[]> {
    let results = (await this.getServerDebitNotes(filter)).sort((a, b) => (b.created_at || 0) - (a.created_at || 0));

    if (!filter) return results;

    // The party narrows at the store, which knows the buyer by its own id and by the key this till
    // holds for her; re-comparing the record's id against that key here would drop the rows it just
    // asked for.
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

  /**
   * One note as the store holds it. Every screen that edits, approves, issues or settles a note
   * starts here, by the store's id, the printed number, or the key this till filed it under.
   */
  async getDebitNoteById(id: string): Promise<CustomerDebitNoteRecord | null> {
    if (!id) return null;
    const row = await readDebitNote(id);

    return row ? this.mapServerDebitNote(row) : null;
  }

  /**
   * A credit note is the store's sales return. The register's screens name it in the debit note's
   * words, so the note's own fields are renamed here; nothing is kept on the till.
   */
  private asCreditNote(ret: SalesReturnRecord, dn?: CustomerDebitNoteRecord): CreditNoteRecord {
    return {
      id: ret.id,
      credit_note_number: ret.return_number,
      credit_note_date: ret.return_date,
      credit_note_time: ret.return_time,
      source_debit_note_id: dn?.id ?? "",
      source_debit_note_number: dn?.debit_note_number ?? "",
      customer_id: ret.customer_id ?? dn?.customer_id ?? "",
      customer_name: ret.customer_name,
      customer_phone: ret.customer_phone,
      customer_gstin: ret.customer_gstin,
      place_of_supply: dn?.place_of_supply ?? "",
      original_invoice_ids: ret.original_invoice_id ? [ret.original_invoice_id] : [],
      original_invoice_numbers: ret.original_invoice_number ? [ret.original_invoice_number] : [],
      invoice_references: ret.original_invoice_number
        ? [{ invoice_number: ret.original_invoice_number, invoice_date: ret.original_invoice_date }]
        : [],
      lines: ret.lines.map((line) => ({
        id: line.id,
        credit_note_id: ret.id,
        allocation_id: "",
        invoice_id: ret.original_invoice_id ?? "",
        invoice_number: ret.original_invoice_number ?? "",
        invoice_date: ret.original_invoice_date ?? "",
        product_id: line.product_id,
        product_name: line.product_name,
        hsn_code: line.hsn_code,
        batch_id: line.batch_id,
        batch_no: line.batch_no,
        expiry_date: line.expiry_date,
        return_qty: Number(line.return_qty) || 0,
        unit_price: Number(line.unit_price) || 0,
        discount_percent: Number(line.discount_percent) || 0,
        discount_amount: Number(line.discount_amount) || 0,
        gst_percent: Number(line.gst_percent) || 0,
        cgst_amount: Number(line.cgst_amount) || 0,
        sgst_amount: Number(line.sgst_amount) || 0,
        igst_amount: Number(line.igst_amount) || 0,
        taxable_amount: Number(line.taxable_amount) || 0,
        total_amount: Number(line.total_amount) || 0,
        condition: line.condition === "restock" ? "restock" : line.condition === "quarantine" ? "quarantine" : "damaged",
        reason: line.reason === "expired" || line.reason === "damaged" || line.reason === "near_expiry" ||
          line.reason === "wrong_item" || line.reason === "excess" || line.reason === "customer_return"
          ? line.reason
          : "other",
      })),
      subtotal: ret.subtotal,
      discount_total: ret.discount_total,
      cgst_total: ret.cgst_total,
      sgst_total: ret.sgst_total,
      igst_total: ret.igst_total,
      tax_total: ret.tax_total,
      round_off: ret.round_off,
      grand_total: ret.grand_total,
      refund_mode: ret.refund_mode,
      refund_status: ret.refund_mode === "Credit Adjust" ? "adjusted" : ret.refund_status,
      status: ret.status === "cancelled" ? "cancelled" : "issued",
      cancellation_reason: ret.cancellation_reason,
      cancelled_at: ret.cancelled_at,
      notes: ret.notes,
      created_at: ret.created_at,
      updated_at: ret.updated_at,
    };
  }

  /** The store's credit notes for a party, newest first — the same rows the returns register lists. */
  async getCreditNotes(filter?: { customerId?: string; startDate?: string; endDate?: string }): Promise<CreditNoteRecord[]> {
    const notes = await salesReturnService.getSalesReturns({ startDate: filter?.startDate, endDate: filter?.endDate });
    const customerId = filter?.customerId;

    return notes
      .filter((ret) => !customerId || String(ret.customer_id ?? "") === String(customerId))
      .map((ret) => this.asCreditNote(ret));
  }

  async getCreditNoteById(id: string): Promise<CreditNoteRecord | null> {
    const ret = await salesReturnService.getSalesReturnById(id);

    return ret ? this.asCreditNote(ret) : null;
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
