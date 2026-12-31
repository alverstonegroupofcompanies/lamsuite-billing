import { companySettingsService } from "../settings/companySettingsService";
import { round2 } from "../billing/billingCalculations";
import { serverTimeToEpoch } from "../dateTimeUtils";
import { calculateDocumentTaxes, cleanStateCode, type TaxEngineDocumentTotals } from "../tax-engine/taxEngine";
import {
  chargePayload,
  engineLines,
  legacyFreightCharge,
  resolveCharges,
  type PurchaseChargeInput,
  type ResolvedCharge,
} from "./chargePosting";
import { calculateLineMargin } from "./purchaseEntryUtils";
import type { PurchaseChargeRecord } from "../reports/purchaseChargeRegister";
import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { listStorePurchases, readLastInward, readStorePurchase } from "../data/serverPurchases";
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";
import type { SaveOutcome, ServerDocument } from "../data/types";
import { isPharmacistRefusal, PharmacistConfirmationRequiredError } from "../billing/pharmacistGate";

/** Document totals the purchase screens read. `engine` is the same pass in full detail. */
export interface PurchaseDocumentTotals {
  subtotal: number;
  discountTotal: number;
  billDiscountAmount: number;
  taxTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  cessTotal: number;
  freightCharges: number;
  roundOff: number;
  grandTotal: number;
  totalUnits: number;
  taxableSubtotal: number;
  chargeTotal: number;
  chargeTaxTotal: number;
  landedCostAddition: number;
  expenseChargeTotal: number;
  engine: TaxEngineDocumentTotals;
}

export interface PurchaseLineItemInput {
  product_id: string;
  product_name: string;
  hsn_code?: string;
  unit_name?: string;
  sub_unit_name?: string;
  manufacturer_name?: string;
  brand_name?: string;
  batch_no: string;
  mfg_date?: string;
  expiry_date: string;
  pack_qty: number; // billed packs
  loose_qty?: number; // billed loose units
  free_qty?: number; // bonus packs
  free_loose_qty?: number; // bonus loose units
  units_per_pack?: number;
  scheme_rule?: string;
  mrp_includes_tax?: boolean;
  manufacturer_id?: string;
  rack_location?: string;
  batch_barcode?: string;
  batch_status?: "active" | "blocked" | "quarantined" | "expired";
  qty?: number; // legacy alias for pack_qty
  purchase_rate: number; // rate per pack (ex-tax)
  ptr?: number; // trade price to retailer
  pts?: number; // price to stockist
  ptss?: number; // price to sub-stockist
  discount_type?: "percent" | "amount";
  discount_percent?: number; // trade discount %
  discount_amount?: number; // scheme / cash discount amount
  mrp?: number;
  selling_rate?: number;
  gst_percent: number;
  cess_percent?: number;
  shelf_location?: string;
  /** CR-C D1: chargeable weight entered on the line so a weight-spread charge needs no master data. */
  gross_weight_kg?: number;
}

export interface PurchaseLineCalculation {
  billed_units: number;
  free_units: number;
  total_stock_units: number;
  gross_amount: number;
  discount_amount: number;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  cess_amount: number;
  total_tax: number;
  total_amount: number;
  effective_unit_cost: number;
  margin_percent: number;
}

export interface PurchaseDocumentInput {
  purchase_number?: string;
  module_key?: "purchase" | "po" | "pr";
  supplier_id: string;
  supplier_name: string;
  supplier_gstin?: string;
  supplier_invoice_no: string;
  purchase_date: string;
  due_date?: string;
  place_of_supply?: string;
  is_interstate?: boolean;
  is_rcm?: boolean;
  itc_eligibility?: "eligible" | "ineligible" | "blocked";
  lines: PurchaseLineItemInput[];
  /** CR-C: the charges section of the purchase screen (Alt+F). Posted with the bill. */
  charges?: PurchaseChargeInput[];
  round_off?: number;
  freight_charges?: number;
  bill_discount_type?: "percent" | "amount";
  bill_discount?: number;
  notes?: string;
  po_id?: string;
  /** A cash bill is paid as it is filed; a credit bill is owed to the supplier. */
  payment_type?: "cash" | "credit";
  /** IST-011/013: files this bill as the conversion of a sent inter-store invoice. */
  inter_store_document_id?: number;
  /** IST-010: why the total differs from the sales invoice beyond the pair's tolerance. */
  mismatch_reason?: string;
  /** IST-019: the pharmacist who vouches for scheduled drugs on a converted bill. */
  pharmacist_id?: string;
  pharmacist_pin?: string;
}

export interface PurchaseDocumentRecord {
  id: string;
  payment_type?: "cash" | "credit";
  purchase_number: string;
  module_key: string;
  supplier_id: string;
  supplier_name: string;
  supplier_gstin?: string;
  supplier_invoice_no: string;
  purchase_date: string;
  due_date?: string;
  place_of_supply?: string;
  is_interstate: number;
  is_rcm: number;
  itc_eligibility: string;
  subtotal: number;
  discount_total: number;
  bill_discount_type?: "percent" | "amount";
  bill_discount?: number;
  freight_charges?: number;
  tax_total: number;
  cgst_total: number;
  sgst_total: number;
  igst_total: number;
  cess_total?: number;
  round_off: number;
  grand_total: number;
  paid_amount: number;
  payment_status: "unpaid" | "partial" | "paid";
  status: "received" | "draft" | "cancelled";
  cancel_reason?: string;
  is_revised?: number;
  edit_history?: string;
  notes?: string;
  sync_state: string;
  external_id: string;
  created_at: number;
  updated_at: number;
}

export interface PurchaseItemRecord {
  id: string;
  purchase_id: string;
  product_id: string;
  product_name: string;
  hsn_code?: string;
  batch_id: string;
  batch_no: string;
  mfg_date?: string;
  expiry_date: string;
  pack_qty: number;
  loose_qty: number;
  free_qty: number;
  free_loose_qty?: number;
  units_per_pack: number;
  total_units: number;
  purchase_rate: number;
  ptr?: number;
  pts?: number;
  ptss?: number;
  discount_type?: "percent" | "amount";
  discount_percent: number;
  discount_amount: number;
  effective_unit_cost: number;
  taxable_amount: number;
  mrp?: number;
  selling_rate?: number;
  gst_percent: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  cess_amount: number;
  tax_amount: number;
  total_amount: number;
  /** CR-C: the weight this line was received at, its share of the bill's charges, and the cost per unit after them. */
  gross_weight_kg?: number | null;
  charge_allocation?: number;
  landed_unit_cost?: number | null;
}

export class PurchaseService {
  /**
   * The inward number is the server's, drawn inside the committing transaction. Until the
   * bill saves there is no number to show, so the screen says so rather than printing a
   * preview that the filed bill would not carry.
   */
  async previewNextPurchaseNumber(): Promise<string> {
    return "PB-NEW";
  }

  /**
   * Has this supplier's bill already been entered? The book that answers is the store's, so a bill
   * keyed at another counter — or last month, before this machine was paired — is seen here.
   */
  async checkDuplicateInvoice(
    supplierId: string,
    supplierInvoiceNo: string,
    excludePurchaseId?: string
  ): Promise<PurchaseDocumentRecord | null> {
    if (!supplierId || !supplierInvoiceNo) return null;
    const cleanNo = supplierInvoiceNo.trim().toLowerCase();

    const rows = await listStorePurchases({
      module: "purchases",
      search: supplierInvoiceNo.trim(),
      supplierId,
    });

    const found = rows
      .map((row) => this.mapServerPurchase(row))
      .find(
        (doc): doc is PurchaseDocumentRecord =>
          Boolean(doc) &&
          doc!.id !== excludePurchaseId &&
          doc!.external_id !== excludePurchaseId &&
          doc!.status !== "cancelled" &&
          doc!.supplier_invoice_no?.trim().toLowerCase() === cleanNo
      );

    return found || null;
  }

  /**
   * Calculates all mathematical components for a single line item
   */
  calculateLineTotals(line: PurchaseLineItemInput, isInterstate = false): PurchaseLineCalculation {
    const packs = Math.max(0, line.pack_qty ?? line.qty ?? 0);
    const loose = Math.max(0, line.loose_qty || 0);
    const free = Math.max(0, line.free_qty || 0);
    const unitsPerPack = Math.max(1, line.units_per_pack || 1);

    const settings = companySettingsService.getSettings();
    const storeState = settings.state_code || "32";
    const defaultTaxMode = settings.purchase_tax_mode || "exclusive";
    // Legacy callers without an explicit type may pass both a trade % and a
    // flat scheme amount; the engine applies both. Typed lines are exclusive.
    const discountType = line.discount_type;

    const doc = calculateDocumentTaxes({
      store_state: storeState,
      place_of_supply: isInterstate ? (cleanStateCode(storeState) === "32" ? "29-Karnataka" : "32-Kerala") : storeState,
      default_tax_mode: defaultTaxMode,
      lines: [
        {
          qty: packs,
          loose_qty: loose,
          free_qty: free,
          free_loose_qty: Math.max(0, line.free_loose_qty || 0),
          units_per_pack: unitsPerPack,
          unit_price: line.purchase_rate,
          mrp: line.mrp,
          rate_basis: "ptr",
          discount_percent: discountType === "amount" ? 0 : line.discount_percent,
          discount_amount: discountType === "percent" ? 0 : line.discount_amount,
          gst_percent: line.gst_percent,
          cess_percent: line.cess_percent,
          is_tax_inclusive: defaultTaxMode === "inclusive",
        },
      ],
      auto_round_off: false,
    });

    const c = doc.lines[0];
    const marginPercent = calculateLineMargin(
      line.purchase_rate,
      line.selling_rate || line.mrp || 0,
      (line.gst_percent || 0) + (line.cess_percent || 0),
      settings.tax_mode !== "exclusive"
    ).marginPercent;

    return {
      billed_units: c.billed_units,
      free_units: c.free_units,
      total_stock_units: c.total_units,
      gross_amount: c.gross_amount,
      discount_amount: c.line_discount,
      taxable_amount: c.taxable_amount,
      cgst_amount: c.cgst_amount,
      sgst_amount: c.sgst_amount,
      igst_amount: c.igst_amount,
      cess_amount: c.cess_amount,
      total_tax: c.total_tax,
      total_amount: c.total_amount,
      effective_unit_cost: c.effective_unit_cost || 0,
      margin_percent: marginPercent,
    };
  }

  /**
   * The one statutory pass: the shared engine prices the lines, the bill discount and this
   * bill's charges together, so the totals bar, the supplier-invoice check and the posted
   * document cannot disagree (CR-C). Legacy freight no longer joins after the engine — it
   * enters as a 0% Freight charge, so its round-off and spread stay the engine's (PUR-017).
   */
  calculateDocumentEngine(
    lines: PurchaseLineItemInput[],
    opts: {
      isInterstate?: boolean;
      bill_discount_type?: "percent" | "amount";
      bill_discount_value?: number;
      round_off?: number | null;
      charges?: ResolvedCharge[];
    } = {}
  ): TaxEngineDocumentTotals {
    const settings = companySettingsService.getSettings();
    const storeState = settings.state_code || "32";
    const defaultTaxMode = settings.purchase_tax_mode || "exclusive";
    const isInterstate = Boolean(opts.isInterstate);

    return calculateDocumentTaxes({
      store_state: storeState,
      place_of_supply: isInterstate
        ? cleanStateCode(storeState) === "32"
          ? "29-Karnataka"
          : "32-Kerala"
        : storeState,
      default_tax_mode: defaultTaxMode,
      lines: engineLines(lines, { taxInclusive: defaultTaxMode === "inclusive" }),
      bill_discount: {
        type: opts.bill_discount_type || "amount",
        value: Math.max(0, opts.bill_discount_value || 0),
      },
      charges: opts.charges || [],
      // CR-C-11 / PUR-016: the store decides whether a separately-paid charge is money the
      // supplier is owed. The answer each bill got is stored on its charge rows, so a later
      // policy change cannot restate a bill that has already been printed.
      separately_paid_in_payable: Boolean(settings.purchase_charges?.separately_paid_in_payable),
      auto_round_off: opts.round_off == null,
      manual_round_off: opts.round_off ?? null,
    });
  }

  /**
   * Document totals for the screens that only need numbers. A bill with charges takes every
   * figure from the engine; one without keeps the pre-CR-C arithmetic, legacy freight included.
   */
  calculateDocumentTotals(
    lines: PurchaseLineItemInput[],
    isInterstate = false,
    opts: {
      bill_discount_type?: "percent" | "amount";
      bill_discount_value?: number;
      freight_charges?: number;
      round_off?: number | null;
      charges?: ResolvedCharge[];
    } = {}
  ): PurchaseDocumentTotals {
    const doc = this.calculateDocumentEngine(lines, {
      isInterstate,
      bill_discount_type: opts.bill_discount_type,
      bill_discount_value: opts.bill_discount_value,
      round_off: opts.round_off,
      charges: opts.charges,
    });

    const hasCharges = Boolean(opts.charges?.length);
    const freight = round2(opts.freight_charges || 0);
    const netBeforeRound = round2(doc.net_before_round + (hasCharges ? 0 : freight));
    const roundOff =
      opts.round_off != null
        ? round2(opts.round_off)
        : hasCharges
          ? round2(doc.round_off)
          : round2(Math.round(netBeforeRound) - netBeforeRound);
    const grandTotal = Math.max(0, round2(netBeforeRound + roundOff));
    const totalUnits = lines.reduce((sum, line) => {
      const upp = Math.max(1, line.units_per_pack || 1);
      const billed = Math.max(0, line.pack_qty ?? line.qty ?? 0) * upp + Math.max(0, line.loose_qty || 0);
      const free = Math.max(0, line.free_qty || 0) * upp + Math.max(0, line.free_loose_qty || 0);
      return sum + billed + free;
    }, 0);

    return {
      subtotal: doc.gross_subtotal,
      discountTotal: round2(doc.line_discount_total + doc.bill_discount_total),
      billDiscountAmount: doc.bill_discount_total,
      taxTotal: doc.total_tax,
      cgstTotal: doc.cgst_total,
      sgstTotal: doc.sgst_total,
      igstTotal: doc.igst_total,
      cessTotal: doc.cess_total,
      freightCharges: freight,
      roundOff,
      grandTotal,
      totalUnits,
      taxableSubtotal: doc.taxable_subtotal,
      chargeTotal: round2(doc.charge_taxable_total),
      chargeTaxTotal: round2(doc.charge_tax_total),
      landedCostAddition: round2(doc.landed_cost_addition),
      expenseChargeTotal: round2(doc.expense_charge_total),
      engine: doc,
    };
  }

  /**
   * Atomic record of inward purchase bill
   */
  async recordInwardPurchaseBill(doc: PurchaseDocumentInput): Promise<{
    success: boolean;
    purchaseId: string;
    purchaseNumber: string;
    /** Whether the server has actually taken the bill yet (PUR-01/05). */
    syncState?: "synced" | "pending";
    syncMessage?: string;
  }> {
    if (!doc.supplier_name?.trim() || !doc.supplier_invoice_no?.trim()) {
      throw new Error("Supplier name and supplier invoice number are required");
    }
    if (doc.lines.length === 0) {
      throw new Error("Cannot save purchase bill with no items");
    }

    // Resolved before a single row moves: a charge against a head this store does not have,
    // or one that would drive the payable below zero, must refuse the whole bill instead of
    // leaving half of it posted (rule R12, PUR-014).
    const docCharges = doc.charges?.length
      ? await resolveCharges(doc.charges, doc.place_of_supply ?? null)
      : await legacyFreightCharge(doc.freight_charges || 0, doc.place_of_supply ?? null);

    const isInterstate = Boolean(doc.is_interstate);
    const docTotals = this.calculateDocumentTotals(doc.lines, isInterstate, {
      bill_discount_type: doc.bill_discount_type,
      bill_discount_value: doc.bill_discount,
      freight_charges: doc.freight_charges,
      round_off: doc.round_off,
      charges: docCharges,
    });

    // The grand total is clamped at zero for display, so the unclamped figure is what the
    // till checks — the same rule the server applies before it writes a purchase.
    if (docCharges.length && round2(docTotals.engine.net_before_round + docTotals.roundOff) < 0) {
      throw new Error("The charges on this bill would take the payable below zero.");
    }

    // ONL-001: the server files the bill — its number, its stock, its charges and the
    // supplier's balance. The till keeps no second copy of it: the purchase screen, the
    // drawer and the print all re-read the store's rows. The till id keys the retry, so a
    // lost answer can be asked about instead of filing the bill twice.
    const purchaseId = `pb_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
    const payload = this.buildPurchasePayload(doc, purchaseId, docCharges);
    const document = await this.runPurchaseCommand("purchase.create", purchaseId, payload);

    return {
      success: true,
      purchaseId,
      purchaseNumber: document.number ?? String((document.raw as any)?.document_number ?? ""),
      syncState: "synced",
    };
  }

  /** The live door's body: the server's field names, the till's durable id, no store number. */
  private buildPurchasePayload(
    doc: PurchaseDocumentInput,
    externalId: string,
    charges: ResolvedCharge[],
  ): Record<string, unknown> {
    return {
      external_id: externalId,
      supplier_id: doc.supplier_id,
      supplier_name: doc.supplier_name,
      supplier_gstin: doc.supplier_gstin,
      invoice_number: doc.supplier_invoice_no,
      supplier_invoice_no: doc.supplier_invoice_no,
      invoice_date: doc.purchase_date,
      due_date: doc.due_date,
      payment_type: doc.payment_type,
      po_id: doc.po_id,
      place_of_supply: doc.place_of_supply,
      is_interstate: doc.is_interstate ? 1 : 0,
      is_rcm: doc.is_rcm ? 1 : 0,
      itc_eligibility: doc.itc_eligibility,
      bill_discount_type: doc.bill_discount_type,
      bill_discount: doc.bill_discount,
      freight_charges: doc.freight_charges,
      round_off: doc.round_off,
      notes: doc.notes,
      ...(doc.inter_store_document_id
        ? {
            inter_store_document_id: doc.inter_store_document_id,
            mismatch_reason: doc.mismatch_reason,
            pharmacist_id: doc.pharmacist_id,
            pharmacist_pin: doc.pharmacist_pin,
          }
        : {}),
      charges: chargePayload(charges),
      lines: doc.lines.map((line) => this.serverLine(line)),
    };
  }

  private serverLine(line: PurchaseLineItemInput): Record<string, unknown> {
    return {
      product_id: line.product_id,
      product_name: line.product_name,
      hsn_code: line.hsn_code,
      batch_no: line.batch_no,
      mfg_date: line.mfg_date,
      expiry_date: line.expiry_date,
      pack_qty: line.pack_qty ?? line.qty ?? 0,
      loose_qty: line.loose_qty || 0,
      free_qty: line.free_qty || 0,
      free_loose_qty: line.free_loose_qty || 0,
      units_per_pack: line.units_per_pack,
      unit_name: line.unit_name,
      sub_unit_name: line.sub_unit_name,
      scheme_rule: line.scheme_rule,
      mrp_includes_tax: line.mrp_includes_tax,
      manufacturer_id: line.manufacturer_id,
      manufacturer_name: line.manufacturer_name,
      rack_location: line.rack_location,
      shelf_location: line.shelf_location,
      batch_barcode: line.batch_barcode,
      batch_status: line.batch_status,
      qty: line.pack_qty ?? line.qty,
      purchase_rate: line.purchase_rate,
      ptr: line.ptr,
      pts: line.pts,
      ptss: line.ptss,
      discount_type: line.discount_type || "percent",
      discount_percent: line.discount_percent,
      discount_amount: line.discount_amount,
      mrp: line.mrp,
      selling_rate: line.selling_rate,
      gst_percent: line.gst_percent,
      cess_percent: line.cess_percent,
      gross_weight_kg: line.gross_weight_kg,
    };
  }

  /**
   * One purchase command through the seam. A refusal is the server's answer and is shown;
   * an unanswered write is recorded for the Failed saves list under the same key, so the
   * retry asks about that bill instead of filing another.
   */
  private async runPurchaseCommand(
    kind: "purchase.create" | "purchase.revise" | "purchase.cancel",
    key: string,
    payload: Record<string, unknown>,
  ): Promise<ServerDocument> {
    let outcome: SaveOutcome;
    try {
      outcome = await writeResolver.run({ key, kind, payload });
    } catch (error) {
      if (error instanceof SaveInProgressError) {
        throw new Error("A purchase is already being saved. Wait for the server's answer.");
      }
      throw error;
    }

    if (outcome.status === "saved") return outcome.document;

    if (outcome.status === "not_saved") {
      const rule = parseBusinessRuleError(outcome.body ?? null);
      // IST-019: a scheduled drug on a converted bill is a prompt, not a dead end.
      if (rule && isPharmacistRefusal(rule.code)) throw new PharmacistConfirmationRequiredError(rule, key);
      throw new Error(rule ? formatBusinessRuleError(rule) : (outcome.reason || "The server refused the purchase."));
    }

    uncertainSavesStore.record({ key, kind, payload }, outcome);
    throw new Error(
      "The server never confirmed this purchase. Do not post it again — retry it from Failed saves.",
    );
  }

  /**
   * Cancel / Void a purchase bill. The guard reads the store's row first: a bill the store does not
   * have is nothing to void, and one it already cancelled is answered instead of sent again.
   */
  async cancelPurchaseBill(purchaseId: string, reason: string): Promise<{ success: boolean }> {
    const doc = await readStorePurchase(purchaseId);
    if (!doc) throw new Error("Purchase bill not found");
    if (String(doc.status) === "cancelled") throw new Error("Purchase bill is already cancelled");

    // ONL-001: the void is the server's — it gives the stock, the charges and the supplier's
    // balance back exactly once and keeps the bill's number. The till records nothing of its own:
    // the register re-reads the store's answer, so a second counter sees the void too.
    const tillId = String(doc.external_id || purchaseId);
    await this.runPurchaseCommand("purchase.cancel", `pc_${tillId}_${Date.now()}`, { id: tillId, reason });

    return { success: true };
  }

  /**
   * The inward register is the store's book, paged to the end: a bill bought before this till was
   * paired, entered at another counter, or imported from the old panel is on this screen without
   * anything being downloaded onto the machine. A store that will not answer is a failed read the
   * counter sees, never a store with no purchases.
   */
  async getAllPurchaseDocuments(): Promise<PurchaseDocumentRecord[]> {
    const rows = await listStorePurchases({ module: "purchases" });

    return rows
      .map((row) => this.mapServerPurchase(row))
      .filter((doc): doc is PurchaseDocumentRecord => doc !== null)
      .sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  }

  /** A `purchase_items` row: ids as strings and decimals as numbers, which the store answers as text. */
  private mapItemRow(row: Record<string, any>): Record<string, any> {
    const item: Record<string, any> = { ...row };
    for (const key of ["id", "purchase_id", "product_id", "batch_id"]) {
      item[key] = String(row[key] ?? "");
    }
    for (const key of [
      "pack_qty", "loose_qty", "free_qty", "free_loose_qty", "purchase_rate", "discount_percent",
      "discount_amount", "effective_unit_cost", "taxable_amount", "gst_percent", "cgst_amount",
      "sgst_amount", "igst_amount", "cess_amount", "tax_amount", "total_amount", "charge_allocation",
    ]) {
      item[key] = Number(row[key] ?? 0) || 0;
    }
    for (const key of ["ptr", "pts", "ptss", "mrp", "selling_rate", "landed_unit_cost", "gross_weight_kg"]) {
      item[key] = row[key] == null ? undefined : Number(row[key]);
    }
    item.units_per_pack = Number(row.units_per_pack) || 1;
    item.total_units =
      Number(row.total_units) || (item.pack_qty + item.free_qty) * item.units_per_pack + item.loose_qty + item.free_loose_qty;
    return item;
  }

  private mapServerPurchase(row: any): PurchaseDocumentRecord | null {
    if (!row || (row.id == null && !row.invoice_number)) return null;

    const items = (Array.isArray(row.items) ? (row.items as Record<string, any>[]) : []).map((item) =>
      this.mapItemRow(item)
    );
    const grandTotal = Number(row.grand_total || 0);
    const paid = Number(row.paid_amount || 0);

    return {
      id: String(row.external_id || row.id),
      purchase_number: String(row.document_number || row.invoice_number || `PUR-${row.id}`),
      module_key: row.module_key || "purchase",
      payment_type: row.payment_type || undefined,
      supplier_id: String(row.supplier_id ?? ""),
      supplier_name: row.supplier_name || "Supplier",
      supplier_gstin: row.supplier_gstin || undefined,
      supplier_invoice_no: row.supplier_invoice_no || "",
      purchase_date: String(row.invoice_date || "").slice(0, 10),
      place_of_supply: row.place_of_supply || undefined,
      is_interstate: Number(row.is_interstate || 0),
      is_rcm: Number(row.is_rcm || 0),
      itc_eligibility: row.itc_eligibility || "eligible",
      subtotal: Number(row.subtotal || 0),
      discount_total: Number(row.bill_discount || 0),
      bill_discount_type: row.bill_discount_type || undefined,
      bill_discount: Number(row.bill_discount || 0),
      freight_charges: Number(row.freight_charges || 0),
      tax_total: Number(row.tax_total || 0),
      cgst_total: Number(row.cgst_total || 0),
      sgst_total: Number(row.sgst_total || 0),
      igst_total: Number(row.igst_total || 0),
      cess_total: Number(row.cess_total || 0),
      round_off: Number(row.round_off || 0),
      grand_total: grandTotal,
      paid_amount: paid,
      payment_status: paid >= grandTotal && grandTotal > 0 ? "paid" : paid > 0 ? "partial" : "unpaid",
      status: row.status === "cancelled" ? "cancelled" : "received",
      notes: row.notes || undefined,
      sync_state: "synced",
      external_id: String(row.external_id || ""),
      // The server answers both an ISO instant and the bare timestamp SQLite stores.
      created_at: serverTimeToEpoch(row.created_at) || serverTimeToEpoch(row.invoice_date),
      updated_at: serverTimeToEpoch(row.updated_at),
      // Kept so the details drawer can show lines of a bill this device never recorded locally.
      lines: items,
    } as PurchaseDocumentRecord;
  }

  /**
   * One inward bill, with the lines and the charge rows the store filed it with. The charges come
   * back with the bill because the purchase screen edits them as one document; a bill keyed before
   * CR-C owns no rows and its freight scalar is the caller's to present (PUR-017) — this read never
   * invents a charge row for it.
   */
  async getPurchaseBillById(
    purchaseId: string
  ): Promise<{
    document: PurchaseDocumentRecord;
    items: PurchaseItemRecord[];
    charges: PurchaseChargeRecord[];
  } | null> {
    const row = await readStorePurchase(purchaseId);
    const doc = row ? this.mapServerPurchase(row) : null;
    if (!row || !doc) return null;

    const charges = (Array.isArray(row.charges) ? (row.charges as Record<string, any>[]) : [])
      .map((charge) => this.mapChargeRow(charge))
      .sort((a, b) => (a.seq || 0) - (b.seq || 0));

    return {
      document: doc,
      items: (((doc as any).lines ?? []) as PurchaseItemRecord[]),
      charges,
    };
  }

  /** A `purchase_charges` row as the charge grid reads it; the store answers its decimals as strings. */
  private mapChargeRow(row: Record<string, any>): PurchaseChargeRecord {
    const num = (value: unknown): number => {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };

    return {
      ...row,
      id: String(row.id ?? ""),
      purchase_id: String(row.purchase_id ?? ""),
      seq: num(row.seq),
      head_code: String(row.head_code ?? ""),
      head_name: String(row.head_name ?? ""),
      treatment: String(row.treatment ?? "landed"),
      spread_method: String(row.spread_method ?? "flat"),
      itc_eligibility: String(row.itc_eligibility ?? "eligible"),
      amount: num(row.amount),
      gst_percent: num(row.gst_percent),
      taxable_amount: num(row.taxable_amount),
      cgst_amount: num(row.cgst_amount),
      sgst_amount: num(row.sgst_amount),
      igst_amount: num(row.igst_amount),
      cess_amount: num(row.cess_amount),
      total_amount: num(row.total_amount),
      allocated_amount: num(row.allocated_amount),
      reversed_amount: row.reversed_amount == null ? undefined : num(row.reversed_amount),
      created_at: serverTimeToEpoch(row.created_at) || undefined,
    } as PurchaseChargeRecord;
  }

  /**
   * The last price this store paid for a product, and the bill it paid it on — asked of the store, so
   * a rate typed at another counter is the hint here too. A product the store never bought in, or a
   * store that will not answer, gives no hint; nothing is invented from the item master.
   */
  async getLastPurchaseForItem(
    productId: string,
    supplierId?: string
  ): Promise<{
    rate: number;
    mrp?: number;
    discount_percent?: number;
    units_per_pack?: number;
  scheme_rule?: string;
  mrp_includes_tax?: boolean;
  manufacturer_id?: string;
  rack_location?: string;
  batch_barcode?: string;
  batch_status?: "active" | "blocked" | "quarantined" | "expired";
    gst_percent?: number;
    selling_rate?: number;
    hsn_code?: string;
    purchase_number?: string;
    purchase_date?: string;
  } | null> {
    if (!productId) return null;

    const last = await readLastInward({ productId, supplierId });
    if (!last) return null;

    return {
      rate: Number(last.purchase_rate) || 0,
      mrp: last.mrp === null || last.mrp === undefined ? undefined : Number(last.mrp),
      discount_percent: Number(last.discount_percent) || 0,
      units_per_pack: Number(last.units_per_pack) || 0,
      gst_percent: Number(last.gst_percent) || 0,
      selling_rate:
        last.selling_rate === null || last.selling_rate === undefined ? undefined : Number(last.selling_rate),
      hsn_code: last.hsn_code === null || last.hsn_code === undefined ? undefined : String(last.hsn_code),
      purchase_number: last.purchase_number ? String(last.purchase_number) : undefined,
      purchase_date: last.purchase_date ? String(last.purchase_date) : undefined,
    };
  }

  /**
   * Revise a filed inward bill. The store re-posts it — the stock deltas, the charge spread and the
   * supplier's balance move by the difference between the lines it holds and these — and keeps the
   * number the bill was filed under. The till writes nothing of its own.
   */
  async updatePurchaseBill(
    purchaseId: string,
    doc: PurchaseDocumentInput,
    reason = "Purchase bill revised"
  ): Promise<{
    success: boolean;
    purchaseId: string;
    purchaseNumber: string;
    syncState?: "synced" | "pending";
    syncMessage?: string;
  }> {
    // The bill being edited is the store's, so the guards — it exists, it is not void, the supplier
    // invoice is not already on another bill — are asked of the store rather than of this machine.
    const stored = await readStorePurchase(purchaseId);
    const originalDoc = stored ? this.mapServerPurchase(stored) : null;
    if (!originalDoc) throw new Error("Purchase bill not found");
    if (originalDoc.status === "cancelled") throw new Error("Cannot edit a cancelled purchase bill");

    // The store answers a party with its row id and the till names it with its own key, so an edit
    // cannot tell from those whether the supplier moved. It re-asks every time; the bill being edited
    // is excluded from the answer, so an unchanged invoice still passes.
    if (doc.supplier_id && doc.supplier_invoice_no) {
      const dup = await this.checkDuplicateInvoice(doc.supplier_id, doc.supplier_invoice_no, purchaseId);
      if (dup) {
        throw new Error(`Supplier invoice #${doc.supplier_invoice_no} is already recorded on ${dup.purchase_number}`);
      }
    }

    // Same rule as the inward path: this store's heads are checked before the edit writes anything.
    const docCharges = doc.charges?.length
      ? await resolveCharges(doc.charges, doc.place_of_supply ?? null)
      : await legacyFreightCharge(doc.freight_charges || 0, doc.place_of_supply ?? null);

    const docTotals = this.calculateDocumentTotals(doc.lines, Boolean(doc.is_interstate), {
      bill_discount_type: doc.bill_discount_type,
      bill_discount_value: doc.bill_discount,
      freight_charges: doc.freight_charges,
      round_off: doc.round_off,
      charges: docCharges,
    });

    if (docCharges.length && round2(docTotals.engine.net_before_round + docTotals.roundOff) < 0) {
      throw new Error("The charges on this bill would take the payable below zero.");
    }

    // ONL-001: the revision is re-posted by the server, which moves only the difference
    // between the lines it holds and these. The bill keeps the number it was filed under;
    // the till sends no store number and never steps a series.
    const tillId = String(originalDoc.external_id || originalDoc.id);
    const payload = this.buildPurchasePayload(doc, tillId, docCharges);
    payload.id = tillId;
    payload.items = doc.lines.map((line) => this.serverLine(line));
    payload.notes = doc.notes ? `${doc.notes} (Edited: ${reason})` : `Edited: ${reason}`;

    const key = `pe_${tillId}_${Date.now()}`;
    const document = await this.runPurchaseCommand("purchase.revise", key, payload);

    // Nothing is kept of the edit on this machine. The register, the drawer and the print re-read the
    // store, so a bill edited here shows the same figures at the next counter.
    return {
      success: true,
      purchaseId,
      purchaseNumber: document.number ?? originalDoc.purchase_number,
      syncState: "synced",
    };
  }
}

export const purchaseService = new PurchaseService();
