import { sqliteStorage } from "../db/sqliteStorage";
import { productsStore, type ProductBatch, type ProductItem } from "../masters/productsStore";
import { companySettingsService } from "../settings/companySettingsService";
import { connectionStore } from "../data/connectionStore";
import { round2 } from "../billing/billingCalculations";
import { onlineTransactionService } from "../sync/onlineTransactionService";
import { storeRegistryService } from "../auth/storeRegistryService";
import { storeDeviceService } from "../auth/storeDeviceService";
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
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";
import type { SaveOutcome, ServerDocument } from "../data/types";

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
  batch_no: string;
  mfg_date?: string;
  expiry_date: string;
  pack_qty: number; // billed packs
  loose_qty?: number; // billed loose units
  free_qty?: number; // bonus packs
  free_loose_qty?: number; // bonus loose units
  units_per_pack?: number;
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
}

export interface PurchaseDocumentRecord {
  id: string;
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
   * Check if a supplier invoice has already been entered for this supplier
   */
  async checkDuplicateInvoice(
    supplierId: string,
    supplierInvoiceNo: string,
    excludePurchaseId?: string
  ): Promise<PurchaseDocumentRecord | null> {
    if (!supplierId || !supplierInvoiceNo) return null;
    const cleanNo = supplierInvoiceNo.trim().toLowerCase();

    const allDocs = await sqliteStorage.findAll<PurchaseDocumentRecord>("purchase_documents");
    const found = allDocs.find(
      (d) =>
        d.id !== excludePurchaseId &&
        d.supplier_id === supplierId &&
        d.status !== "cancelled" &&
        d.supplier_invoice_no?.trim().toLowerCase() === cleanNo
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
    // supplier's balance. The till's local rows become a mirror of that answer, never a
    // parallel book. The till id keys the retry so a lost answer can be asked again.
    const purchaseId = `pb_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
    const payload = this.buildPurchasePayload(doc, purchaseId, docCharges);
    const document = await this.runPurchaseCommand("purchase.create", purchaseId, payload);
    await this.mirrorPurchaseToLocalCache(document, doc, purchaseId);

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
      place_of_supply: doc.place_of_supply,
      is_interstate: doc.is_interstate ? 1 : 0,
      is_rcm: doc.is_rcm ? 1 : 0,
      itc_eligibility: doc.itc_eligibility,
      bill_discount_type: doc.bill_discount_type,
      bill_discount: doc.bill_discount,
      freight_charges: doc.freight_charges,
      round_off: doc.round_off,
      notes: doc.notes,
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
      throw new Error(rule ? formatBusinessRuleError(rule) : (outcome.reason || "The server refused the purchase."));
    }

    uncertainSavesStore.record({ key, kind, payload }, outcome);
    throw new Error(
      "The server never confirmed this purchase. Do not post it again — retry it from Failed saves.",
    );
  }

  /** The local row is the server's answer, kept for the list and the details drawer. */
  private async mirrorPurchaseToLocalCache(
    document: ServerDocument,
    doc: PurchaseDocumentInput,
    tillId: string,
  ): Promise<void> {
    const server = (document.raw ?? {}) as Record<string, any>;
    const items = Array.isArray(server.items) ? server.items : [];
    const paid = Number(server.paid_amount ?? 0);
    const total = Number(server.grand_total ?? 0);

    const record = {
      id: tillId,
      server_id: String(document.id),
      purchase_number: document.number ?? String(server.document_number ?? server.invoice_number ?? ""),
      module_key: String(server.module_key ?? "purchase"),
      supplier_id: doc.supplier_id,
      supplier_name: String(server.supplier_name ?? doc.supplier_name),
      supplier_gstin: server.supplier_gstin ?? doc.supplier_gstin,
      supplier_invoice_no: String(server.supplier_invoice_no ?? doc.supplier_invoice_no),
      purchase_date: String(server.invoice_date ?? doc.purchase_date).slice(0, 10),
      due_date: doc.due_date,
      place_of_supply: server.place_of_supply ?? doc.place_of_supply,
      is_interstate: server.is_interstate ? 1 : 0,
      is_rcm: server.is_rcm ? 1 : 0,
      itc_eligibility: String(server.itc_eligibility ?? "eligible"),
      subtotal: Number(server.subtotal ?? 0),
      discount_total: Number(server.bill_discount ?? 0),
      bill_discount_type: server.bill_discount_type ?? "amount",
      bill_discount: Number(server.bill_discount ?? 0),
      freight_charges: Number(server.freight_charges ?? 0),
      tax_total: Number(server.tax_total ?? 0),
      cgst_total: Number(server.cgst_total ?? 0),
      sgst_total: Number(server.sgst_total ?? 0),
      igst_total: Number(server.igst_total ?? 0),
      cess_total: Number(server.cess_total ?? 0),
      round_off: Number(server.round_off ?? 0),
      grand_total: total,
      paid_amount: paid,
      payment_status: paid >= total && total > 0 ? "paid" : paid > 0 ? "partial" : "unpaid",
      status: String(server.status ?? "received"),
      cancel_reason: server.cancel_reason ?? undefined,
      notes: server.notes ?? doc.notes,
      sync_state: "synced",
      external_id: tillId,
      created_at: Date.now(),
      updated_at: Date.now(),
      lines: items,
    } as unknown as PurchaseDocumentRecord;

    await sqliteStorage.insertRecord("purchase_documents", tillId, record as unknown as Record<string, unknown>);
  }

  /**
   * Cancel / Void a purchase bill with safety checks
   */
  async cancelPurchaseBill(purchaseId: string, reason: string): Promise<{ success: boolean }> {
    const doc = await sqliteStorage.findById<PurchaseDocumentRecord>("purchase_documents", purchaseId);
    if (!doc) throw new Error("Purchase bill not found");
    if (doc.status === "cancelled") throw new Error("Purchase bill is already cancelled");

    // ONL-001: the void is the server's — it gives the stock, the charges and the
    // supplier's balance back exactly once and keeps the bill's number. The till
    // records only that answer, never a reversal of its own.
    const tillId = doc.external_id || doc.id;
    const key = `pc_${tillId}_${Date.now()}`;
    await this.runPurchaseCommand("purchase.cancel", key, { id: tillId, reason });

    await sqliteStorage.updateRecord("purchase_documents", purchaseId, {
      status: "cancelled",
      cancel_reason: reason,
      sync_state: "synced",
      updated_at: Date.now(),
    });

    return { success: true };
  }

  /**
   * Fetch purchase bill by ID with its line items and its charge lines.
   *
   * The charges come back with the bill because the purchase screen edits them as one document:
   * a bill keyed before CR-C has no rows, and its freight scalar is the caller's to present
   * (PUR-017) — this read never invents a charge row for it.
   */
  /**
   * Inward bills this store holds on the server — bought before this till was paired, entered at
   * another counter, or imported from the old panel. `purchase_documents` only ever saw the bills
   * typed on this device, so the purchase screen listed nothing while the book was full.
   */
  async getServerPurchases(): Promise<PurchaseDocumentRecord[]> {
    if (connectionStore.serverActionsBlocked()) return [];

    const baseUrl = onlineTransactionService.getEffectiveBaseUrl();
    const deviceHeaders = await storeDeviceService.getDeviceAuthHeaders();
    // The token belongs to a store, so its store is the one to ask about — the registry's local id
    // ("store_main") is not a server store and would be refused as a tenant mismatch.
    const storeId = deviceHeaders["X-Store-Id"] || String(storeRegistryService.getActiveStore()?.id || "1");
    const params = new URLSearchParams({ store_id: storeId, module: "purchases", per_page: "200" });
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
      const rows = Array.isArray(json?.data) ? json.data : [];
      return rows.map((row: any) => this.mapServerPurchase(row)).filter(Boolean) as PurchaseDocumentRecord[];
    } catch (_) {
      // A server that will not answer must not empty the purchase screen; the local book stays.
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * This device's own bills first, then the server's that are not already filed here. A bill pushed
   * from this till carries its own id as `external_id`, so the server copy is recognised and dropped.
   */
  async getAllPurchaseDocuments(): Promise<PurchaseDocumentRecord[]> {
    const [local, server] = await Promise.all([
      sqliteStorage.findAll<PurchaseDocumentRecord>("purchase_documents"),
      this.getServerPurchases(),
    ]);

    const known = new Set<string>();
    for (const doc of local) {
      if (doc.id) known.add(String(doc.id));
      if (doc.external_id) known.add(String(doc.external_id));
      if (doc.purchase_number) known.add(String(doc.purchase_number).toLowerCase());
    }

    const merged = [...local];
    for (const doc of server) {
      if (known.has(doc.id) || known.has(doc.purchase_number.toLowerCase())) continue;
      merged.push(doc);
    }

    return merged.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  }

  private mapServerPurchase(row: any): PurchaseDocumentRecord | null {
    if (!row || (row.id == null && !row.invoice_number)) return null;

    const items = Array.isArray(row.items) ? row.items : [];
    const grandTotal = Number(row.grand_total || 0);
    const paid = Number(row.paid_amount || 0);

    return {
      id: String(row.external_id || row.id),
      purchase_number: String(row.document_number || row.invoice_number || `PUR-${row.id}`),
      module_key: row.module_key || "purchase",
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

  async getPurchaseBillById(
    purchaseId: string
  ): Promise<{
    document: PurchaseDocumentRecord;
    items: PurchaseItemRecord[];
    charges: PurchaseChargeRecord[];
  } | null> {
    const doc = await sqliteStorage.findById<PurchaseDocumentRecord>("purchase_documents", purchaseId);
    if (!doc) {
      // A bill that lives only on the server arrives with its lines attached, which is all the
      // drawer needs — the local charge rows cannot exist for it.
      const remote = (await this.getServerPurchases()).find(
        (d) => d.id === purchaseId || d.external_id === purchaseId || d.purchase_number === purchaseId
      );
      if (!remote) return null;
      return {
        document: remote,
        items: ((remote as any).lines || []) as PurchaseItemRecord[],
        charges: [],
      };
    }

    if (!doc.payment_status) {
      const paid = Number(doc.paid_amount || 0);
      const total = Number(doc.grand_total || 0);
      doc.payment_status = paid >= total && total > 0 ? "paid" : paid > 0 ? "partial" : "unpaid";
    }

    const allItems = await sqliteStorage.findAll<PurchaseItemRecord>("purchase_items");
    let items = allItems.filter((i) => i.purchase_id === purchaseId);

    // Fallback: If legacy bill has no purchase_items rows, reconstruct them from stock_transactions or doc.lines
    if (items.length === 0) {
      if ((doc as any).lines && Array.isArray((doc as any).lines) && (doc as any).lines.length > 0) {
        items = (doc as any).lines;
      } else {
        const stockTxs = await sqliteStorage.findAll<any>("stock_transactions");
        const matchingTxs = stockTxs.filter(
          (tx) => tx.reference_id === purchaseId && tx.event_type === "PURCHASE_RECEIPT"
        );
        if (matchingTxs.length > 0) {
          const batches = await sqliteStorage.findAll<ProductBatch>("product_batches");
          const products = await productsStore.getAllProducts();

          items = matchingTxs.map((tx, idx) => {
            const batch = batches.find((b) => b.id === tx.batch_id);
            const prod = products.find((p) => p.id === tx.product_id);
            const rate = batch?.purchase_rate || tx.unit_cost || (doc.subtotal ? doc.subtotal / (tx.qty_delta || 1) : 0);
            const gst = doc.subtotal && doc.tax_total ? Math.round((doc.tax_total / doc.subtotal) * 100) : 12;
            const total = doc.grand_total || (tx.qty_delta * rate);

            const reconstructedItem: PurchaseItemRecord = {
              id: `pbi_rec_${doc.id}_${idx}`,
              purchase_id: doc.id,
              product_id: tx.product_id,
              product_name: prod?.name || `Inward Item (${batch?.batch_no || tx.product_id})`,
              hsn_code: prod?.hsn_sac_code || "30049099",
              batch_id: tx.batch_id || "",
              batch_no: batch?.batch_no || "BATCH-01",
              expiry_date: batch?.expiry_date || "2027-12-31",
              pack_qty: tx.qty_delta || 1,
              loose_qty: 0,
              free_qty: 0,
              units_per_pack: prod?.units_per_pack || 1,
              total_units: tx.qty_delta || 1,
              purchase_rate: rate,
              discount_percent: 0,
              discount_amount: 0,
              effective_unit_cost: tx.unit_cost || rate,
              mrp: batch?.mrp || prod?.mrp || rate * 1.2,
              selling_rate: batch?.selling_rate || prod?.sel_rate,
              gst_percent: gst,
              cgst_amount: doc.cgst_total || (doc.tax_total ? doc.tax_total / 2 : 0),
              sgst_amount: doc.sgst_total || (doc.tax_total ? doc.tax_total / 2 : 0),
              igst_amount: doc.igst_total || 0,
              cess_amount: doc.cess_total || 0,
              taxable_amount: doc.subtotal || (rate * (tx.qty_delta || 1)),
              tax_amount: doc.tax_total || 0,
              total_amount: total,
            };

            // Backfill to purchase_items so it's permanently stored in SQLite
            sqliteStorage.insertRecord("purchase_items", reconstructedItem.id, reconstructedItem as unknown as Record<string, unknown>).catch(() => {});

            return reconstructedItem;
          });
        }
      }
    }

    const chargeRows = await sqliteStorage
      .findAll<PurchaseChargeRecord>("purchase_charges")
      .catch(() => [] as PurchaseChargeRecord[]);
    const charges = chargeRows
      .filter((row) => String(row.purchase_id) === purchaseId)
      .sort((a, b) => (a.seq || 0) - (b.seq || 0));

    return { document: doc, items, charges };
  }

  /**
   * Retrieves the last recorded purchase details for a product, optionally specific to a supplier.
   * Useful for auto-filling rates, MRP, pack conversions, and displaying last purchase rate hints.
   */
  async getLastPurchaseForItem(
    productId: string,
    supplierId?: string
  ): Promise<{
    rate: number;
    mrp?: number;
    discount_percent?: number;
    units_per_pack?: number;
    gst_percent?: number;
    selling_rate?: number;
    hsn_code?: string;
    purchase_number?: string;
    purchase_date?: string;
  } | null> {
    if (!productId) return null;

    const allItems = await sqliteStorage.findAll<PurchaseItemRecord>("purchase_items");
    const matchingItems = allItems.filter((i) => i.product_id === productId);
    if (matchingItems.length === 0) return null;

    const allDocs = await sqliteStorage.findAll<PurchaseDocumentRecord>("purchase_documents");
    const docMap = new Map<string, PurchaseDocumentRecord>();
    allDocs.forEach((d) => docMap.set(d.id, d));

    // Filter by supplier if provided and valid doc exists
    let candidateItems = matchingItems.map((item) => ({
      item,
      doc: docMap.get(item.purchase_id),
    })).filter((x) => x.doc && x.doc.status !== "cancelled");

    if (candidateItems.length === 0) return null;

    if (supplierId) {
      const supplierMatches = candidateItems.filter((x) => x.doc?.supplier_id === supplierId);
      if (supplierMatches.length > 0) {
        candidateItems = supplierMatches;
      }
    }

    // Sort by doc.created_at descending
    candidateItems.sort((a, b) => (b.doc?.created_at || 0) - (a.doc?.created_at || 0));
    const latest = candidateItems[0];

    return {
      rate: latest.item.purchase_rate,
      mrp: latest.item.mrp,
      discount_percent: latest.item.discount_percent,
      units_per_pack: latest.item.units_per_pack,
      gst_percent: latest.item.gst_percent,
      selling_rate: latest.item.selling_rate,
      hsn_code: latest.item.hsn_code,
      purchase_number: latest.doc?.purchase_number,
      purchase_date: latest.doc?.purchase_date,
    };
  }

  /**
   * Atomic Edit & Revision of an existing Purchase Bill:
   * 1. Reverses original stock received in batch & product master
   * 2. Reverses original supplier ledger credit entry
   * 3. Applies new items, stock updates, and recalculated taxes
   * 4. Updates supplier ledger credit for new total
   * 5. Enqueues sync update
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
    const originalDoc = await sqliteStorage.findById<PurchaseDocumentRecord>("purchase_documents", purchaseId);
    if (!originalDoc) throw new Error("Purchase bill not found");
    if (originalDoc.status === "cancelled") throw new Error("Cannot edit a cancelled purchase bill");

    // Check duplicate invoice if changed
    if (
      (doc.supplier_id !== originalDoc.supplier_id || doc.supplier_invoice_no !== originalDoc.supplier_invoice_no) &&
      doc.supplier_id && doc.supplier_invoice_no
    ) {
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
    const tillId = originalDoc.external_id || originalDoc.id;
    const payload = this.buildPurchasePayload(doc, tillId, docCharges);
    payload.id = tillId;
    payload.items = doc.lines.map((line) => this.serverLine(line));
    payload.notes = doc.notes ? `${doc.notes} (Edited: ${reason})` : `Edited: ${reason}`;

    const key = `pe_${tillId}_${Date.now()}`;
    const document = await this.runPurchaseCommand("purchase.revise", key, payload);
    await this.mirrorPurchaseToLocalCache(document, doc, purchaseId);

    return {
      success: true,
      purchaseId,
      purchaseNumber: document.number ?? originalDoc.purchase_number,
      syncState: "synced",
    };
  }
}

export const purchaseService = new PurchaseService();
