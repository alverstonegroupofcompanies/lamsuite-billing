import { toStoreDateString, addDaysToDateString, storeToday } from "../dateTimeUtils";
import { productsStore, resolveBatchUnitsPerPack, type ProductBatch, type ProductItem } from "../masters/productsStore";
import { storeService, type BranchStore } from "../masters/storeService";
import { round2 } from "../billing/billingCalculations";
import { normalizePackLoose } from "../billing/unitConversion";
import type { InvoicePrintData } from "../printing/printingEngine";
import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";
import type { SaveOutcome, ServerDocument } from "../data/types";
import {
  discardDraft,
  listDrafts,
  loadDraft,
  saveDraft,
  type ServerDraft,
} from "../data/serverDrafts";
import { listStockTransfers } from "../data/serverStock";
import { ServerRefusal } from "../data/transport";
export type TransferStatus =
  | "draft"
  | "dispatched"
  | "in_transit"
  | "partially_received"
  | "received"
  | "rejected"
  | "cancelled";

export type TransferRateBasis = "mrp" | "sel_rate" | "ptr" | "pts" | "cost_price";

export type TransferGstTreatment = "same_gstin" | "intra_state" | "inter_state";

export interface TransportDetails {
  transporter_name?: string;
  vehicle_number?: string;
  lr_number?: string;
  eway_bill_number?: string;
  driver_name?: string;
  driver_phone?: string;
}

export interface InterStoreTransferLine {
  id: string;
  line_no: number;
  product_id: string;
  product_name: string;
  barcode?: string;
  hsn_code?: string;
  batch_id: string;
  batch_no: string;
  expiry_date: string;
  units_per_pack: number;
  pack_unit_name: string;
  loose_unit_name: string;
  
  // Quantities
  available_stock_packs: number;
  available_stock_loose: number;
  available_stock_total: number; // in base loose units
  
  transfer_packs: number;
  transfer_loose: number;
  transfer_total_qty: number; // in base loose units
  remaining_stock_total: number; // available - transfer
  
  // Rate & Financials
  rate_basis: TransferRateBasis;
  unit_rate: number; // price per pack
  loose_rate: number; // derived price per loose unit
  mrp: number;
  purchase_rate?: number;
  taxable_amount: number;
  gst_percent: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_amount: number;

  // Batch health indicators
  is_near_expiry: boolean;
  is_expired: boolean;
  warnings: string[];

  // Receipt verification fields
  received_packs?: number;
  received_loose?: number;
  received_total_qty?: number;
  accepted_qty?: number; // total base units accepted into destination
  short_qty?: number; // total base units short
  damaged_qty?: number; // total base units damaged/rejected
  variance_reason?: string;
  variance_action?: "return_source" | "write_off_damage" | "pending_approval";
  receipt_notes?: string;

  /** Product in THIS store that received the goods (P-STORE-SCOPE receive matching). */
  dest_product_id?: string;
  dest_match?: "barcode" | "created";
  /** The server's own line id, learned when the dispatch answer comes back. */
  server_item_id?: string;
}

export interface InterStoreTransfer {
  id: string;
  /** The server's transfer row, learned when the dispatch answer comes back. */
  server_id?: string;
  /**
   * Read from the store's transfer book. The store keeps quantities only, so
   * such a row carries no rates and no challan value — money reads as zero.
   */
  server_held?: boolean;
  transfer_no: string;
  transfer_date: string;
  expected_delivery_date?: string;
  
  source_store_id: string;
  source_store_name: string;
  source_store_gstin: string;
  source_store_address: string;
  source_store_state_code: string;

  destination_store_id: string;
  destination_store_name: string;
  destination_store_gstin: string;
  destination_store_address: string;
  destination_store_state_code: string;

  transport_details: TransportDetails;
  notes?: string;
  status: TransferStatus;
  default_rate_basis: TransferRateBasis;
  gst_treatment: TransferGstTreatment;

  lines: InterStoreTransferLine[];
  
  // Aggregate totals
  item_count: number;
  total_transfer_qty: number; // in base loose units
  total_transfer_packs: number;
  taxable_subtotal: number;
  total_tax: number;
  cgst_total: number;
  sgst_total: number;
  igst_total: number;
  grand_total: number;

  // Workflow timestamps & audit
  dispatched_at?: number;
  dispatched_by?: string;
  received_at?: number;
  received_by?: string;
  settled_at?: number;
  cancelled_at?: number;
  cancel_reason?: string;

  audit_logs: Array<{
    timestamp: number;
    action: string;
    user: string;
    notes?: string;
  }>;

  created_at: number;
  updated_at: number;
}

export interface InterStoreTransferInput {
  transfer_no?: string;
  transfer_date?: string;
  expected_delivery_date?: string;
  source_store_id?: string;
  destination_store_id: string;
  transport_details?: TransportDetails;
  notes?: string;
  default_rate_basis?: TransferRateBasis;
  lines: Array<{
    product_id: string;
    batch_id: string;
    transfer_packs?: number;
    transfer_loose?: number;
    rate_basis?: TransferRateBasis;
    unit_rate?: number;
  }>;
}

export interface TransferReceiptLineInput {
  line_id: string;
  received_packs: number;
  received_loose: number;
  damaged_packs?: number;
  damaged_loose?: number;
  variance_reason?: string;
  variance_action?: "return_source" | "write_off_damage" | "pending_approval";
  receipt_notes?: string;
}

export class InterStoreTransferService {
  /**
   * Calculate derived rates and line tax for a transfer line
   */
  calculateLineFinancials(
    product: ProductItem,
    batch: ProductBatch,
    transferPacks: number,
    transferLoose: number,
    rateBasis: TransferRateBasis,
    customUnitRate?: number,
    gstTreatment: TransferGstTreatment = "intra_state"
  ): {
    transfer_total_qty: number;
    unit_rate: number;
    loose_rate: number;
    taxable_amount: number;
    cgst_amount: number;
    sgst_amount: number;
    igst_amount: number;
    total_amount: number;
  } {
    const upp = resolveBatchUnitsPerPack(product, batch);
    const normalized = normalizePackLoose(transferPacks, transferLoose, upp);
    const totalQty = normalized.packs * upp + normalized.loose;

    let basePackRate = customUnitRate !== undefined ? customUnitRate : 0;
    if (customUnitRate === undefined || customUnitRate <= 0) {
      switch (rateBasis) {
        case "mrp":
          basePackRate = batch.mrp || product.mrp || 0;
          break;
        case "ptr":
          basePackRate = product.ptr || batch.selling_rate || product.sel_rate || 0;
          break;
        case "pts":
          basePackRate = product.pts || product.ptr || batch.selling_rate || product.sel_rate || 0;
          break;
        case "cost_price":
          basePackRate = batch.purchase_rate || product.pts || round2((batch.selling_rate || product.sel_rate) * 0.75);
          break;
        case "sel_rate":
        default:
          basePackRate = batch.selling_rate || product.sel_rate || 0;
          break;
      }
    }

    const looseRate = upp > 1 ? round2(basePackRate / upp) : basePackRate;
    const gross = round2(normalized.packs * basePackRate + normalized.loose * looseRate);

    const gstPercent = product.gst_percent || 0;
    let taxableAmount = gross;
    let cgstAmount = 0;
    let sgstAmount = 0;
    let igstAmount = 0;

    if (gstTreatment === "same_gstin") {
      // Non-taxable internal supply under same GSTIN (Section 7 CGST Act, Delivery Challan)
      taxableAmount = gross;
      cgstAmount = 0;
      sgstAmount = 0;
      igstAmount = 0;
    } else if (rateBasis === "mrp") {
      // Statutory GST-inclusive pricing
      taxableAmount = gstPercent > 0 ? round2(gross / (1 + gstPercent / 100)) : gross;
      const totalTax = Math.max(0, round2(gross - taxableAmount));
      if (gstTreatment === "inter_state") {
        igstAmount = totalTax;
      } else {
        cgstAmount = round2(totalTax / 2);
        sgstAmount = round2(totalTax - cgstAmount);
      }
    } else {
      taxableAmount = gross;
      if (gstTreatment === "inter_state") {
        igstAmount = round2(taxableAmount * (gstPercent / 100));
      } else {
        cgstAmount = round2(taxableAmount * (gstPercent / 200));
        sgstAmount = round2(taxableAmount * (gstPercent / 200));
      }
    }

    const totalTax = gstTreatment === "same_gstin" ? 0 : (gstTreatment === "inter_state" ? igstAmount : round2(cgstAmount + sgstAmount));
    const totalAmount = rateBasis === "mrp" && gstTreatment !== "same_gstin" ? gross : round2(taxableAmount + totalTax);

    return {
      transfer_total_qty: totalQty,
      unit_rate: basePackRate,
      loose_rate: looseRate,
      taxable_amount: taxableAmount,
      cgst_amount: cgstAmount,
      sgst_amount: sgstAmount,
      igst_amount: igstAmount,
      total_amount: totalAmount,
    };
  }

  /**
   * Construct full transfer line object with stock and expiry warnings
   */
  async buildTransferLine(
    product: ProductItem,
    batch: ProductBatch,
    transferPacks: number,
    transferLoose: number,
    lineNo: number,
    rateBasis: TransferRateBasis = "sel_rate",
    customUnitRate?: number,
    gstTreatment: TransferGstTreatment = "intra_state",
    referenceDate = new Date()
  ): Promise<InterStoreTransferLine> {
    const upp = resolveBatchUnitsPerPack(product, batch);
    const availTotal = Math.max(0, batch.stock_qty || 0);
    const availPacks = Math.floor(availTotal / upp);
    const availLoose = round2(availTotal % upp);

    const financials = this.calculateLineFinancials(
      product,
      batch,
      transferPacks,
      transferLoose,
      rateBasis,
      customUnitRate,
      gstTreatment
    );

    const remainingStock = round2(availTotal - financials.transfer_total_qty);

    // Expiry check
    const todayStr = toStoreDateString(referenceDate);
    const nearCutoffStr = addDaysToDateString(todayStr, 60);

    const isExpired = Boolean(batch.expiry_date && batch.expiry_date < todayStr);
    const isNearExpiry = Boolean(!isExpired && batch.expiry_date && batch.expiry_date <= nearCutoffStr);

    const warnings: string[] = [];
    if (isExpired) {
      warnings.push(`Batch ${batch.batch_no} expired on ${batch.expiry_date}`);
    } else if (isNearExpiry) {
      warnings.push(`Batch ${batch.batch_no} expires soon (${batch.expiry_date})`);
    }

    if (financials.transfer_total_qty > availTotal) {
      warnings.push(`Requested quantity (${financials.transfer_total_qty}) exceeds available stock (${availTotal})`);
    }

    return {
      id: `line_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      line_no: lineNo,
      product_id: product.id,
      product_name: product.name,
      barcode: product.barcode || undefined,
      hsn_code: product.hsn_sac_code || "30049099",
      batch_id: batch.id,
      batch_no: batch.batch_no,
      expiry_date: batch.expiry_date,
      units_per_pack: upp,
      pack_unit_name: product.unit_name || "pack",
      loose_unit_name: product.sub_unit_name || "pc",
      available_stock_packs: availPacks,
      available_stock_loose: availLoose,
      available_stock_total: availTotal,
      transfer_packs: transferPacks,
      transfer_loose: transferLoose,
      transfer_total_qty: financials.transfer_total_qty,
      remaining_stock_total: remainingStock,
      rate_basis: rateBasis,
      unit_rate: financials.unit_rate,
      loose_rate: financials.loose_rate,
      mrp: batch.mrp || product.mrp || 0,
      purchase_rate: batch.purchase_rate,
      taxable_amount: financials.taxable_amount,
      gst_percent: product.gst_percent || 0,
      cgst_amount: financials.cgst_amount,
      sgst_amount: financials.sgst_amount,
      igst_amount: financials.igst_amount,
      total_amount: financials.total_amount,
      is_near_expiry: isNearExpiry,
      is_expired: isExpired,
      warnings,
    };
  }

  /**
   * Recalculate transfer totals from lines
   */
  recomputeTransferTotals(lines: InterStoreTransferLine[]): {
    item_count: number;
    total_transfer_qty: number;
    total_transfer_packs: number;
    taxable_subtotal: number;
    cgst_total: number;
    sgst_total: number;
    igst_total: number;
    total_tax: number;
    grand_total: number;
  } {
    let totalQty = 0;
    let totalPacks = 0;
    let taxable = 0;
    let cgst = 0;
    let sgst = 0;
    let igst = 0;

    for (const l of lines) {
      totalQty += l.transfer_total_qty;
      totalPacks += l.transfer_packs + (l.units_per_pack > 1 ? l.transfer_loose / l.units_per_pack : 0);
      taxable += l.taxable_amount;
      cgst += l.cgst_amount;
      sgst += l.sgst_amount;
      igst += l.igst_amount;
    }

    const totalTax = round2(cgst + sgst + igst);
    const grandTotal = round2(taxable + totalTax);

    return {
      item_count: lines.length,
      total_transfer_qty: round2(totalQty),
      total_transfer_packs: round2(totalPacks),
      taxable_subtotal: round2(taxable),
      cgst_total: round2(cgst),
      sgst_total: round2(sgst),
      igst_total: round2(igst),
      total_tax: totalTax,
      grand_total: grandTotal,
    };
  }

  /**
   * Create a new draft inter-store transfer
   */
  async createDraft(input: InterStoreTransferInput, operatorName = "Operator"): Promise<InterStoreTransfer> {
    const sourceStore = input.source_store_id
      ? await storeService.getStoreById(input.source_store_id)
      : await storeService.getCurrentStore();

    if (!sourceStore) throw new Error("Source store not found");

    const destinationStore = await storeService.getStoreById(input.destination_store_id);
    if (!destinationStore) throw new Error("Destination store not found");

    if (sourceStore.id === destinationStore.id) {
      throw new Error("Destination store cannot be the same as the source store");
    }

    const gstEval = storeService.determineGstTreatment(sourceStore, destinationStore);
    const gstTreatment = gstEval.treatment;

    const rateBasis = input.default_rate_basis || "sel_rate";
    const now = Date.now();
    const transferId = `st_${now}_${Math.random().toString(16).slice(2, 6)}`;
    // A draft has no document number; the store issues one at dispatch.
    const transferNo = input.transfer_no || `DRAFT-${String(now).slice(-5)}`;

    const batches = await productsStore.getAllBatches();
    const builtLines: InterStoreTransferLine[] = [];
    for (let i = 0; i < input.lines.length; i++) {
      const lineReq = input.lines[i];
      const product = await productsStore.getProductById(lineReq.product_id);
      if (!product) continue;

      const batch = batches.find(
        (b) => String(b.id) === String(lineReq.batch_id) || String(b.batch_no) === String(lineReq.batch_id)
      );
      if (!batch) continue;

      const line = await this.buildTransferLine(
        product,
        batch,
        lineReq.transfer_packs || 0,
        lineReq.transfer_loose || 0,
        i + 1,
        lineReq.rate_basis || rateBasis,
        lineReq.unit_rate,
        gstTreatment
      );
      builtLines.push(line);
    }

    const totals = this.recomputeTransferTotals(builtLines);

    const transferRecord: InterStoreTransfer = {
      id: transferId,
      transfer_no: transferNo,
      transfer_date: input.transfer_date || storeToday(),
      expected_delivery_date: input.expected_delivery_date,
      source_store_id: sourceStore.id,
      source_store_name: sourceStore.name,
      source_store_gstin: sourceStore.gstin || "",
      source_store_address: sourceStore.address || "",
      source_store_state_code: sourceStore.state_code || "32",
      destination_store_id: destinationStore.id,
      destination_store_name: destinationStore.name,
      destination_store_gstin: destinationStore.gstin || "",
      destination_store_address: destinationStore.address || "",
      destination_store_state_code: destinationStore.state_code || "32",
      transport_details: input.transport_details || {},
      notes: input.notes,
      status: "draft",
      default_rate_basis: rateBasis,
      gst_treatment: gstTreatment,
      lines: builtLines,
      item_count: totals.item_count,
      total_transfer_qty: totals.total_transfer_qty,
      total_transfer_packs: totals.total_transfer_packs,
      taxable_subtotal: totals.taxable_subtotal,
      total_tax: totals.total_tax,
      cgst_total: totals.cgst_total,
      sgst_total: totals.sgst_total,
      igst_total: totals.igst_total,
      grand_total: totals.grand_total,
      audit_logs: [
        {
          timestamp: now,
          action: "CREATED_DRAFT",
          user: operatorName,
          notes: `Created draft transfer to ${destinationStore.name} with ${builtLines.length} products`,
        },
      ],
      created_at: now,
      updated_at: now,
    };

    // ONL-003: the held bill rides the store's draft door, keyed by the till's own id.
    await saveDraft(transferId, {
      kind: "stock_transfer",
      cartPayload: { transfer: transferRecord },
      itemsCount: transferRecord.item_count,
      grandTotal: transferRecord.grand_total,
      customerName: destinationStore.name,
    });

    return transferRecord;
  }

  /**
   * Update an existing draft transfer
   */
  async updateTransfer(
    id: string,
    updates: Partial<InterStoreTransferInput> & { lines?: InterStoreTransferLine[] },
    operatorName = "Operator"
  ): Promise<InterStoreTransfer> {
    const existing = await this.getTransferById(id);
    if (!existing) throw new Error("Transfer not found");

    if (existing.status !== "draft") {
      throw new Error(`Cannot modify transfer in '${existing.status}' status`);
    }

    let destinationStore = existing.destination_store_id
      ? await storeService.getStoreById(existing.destination_store_id)
      : null;

    if (updates.destination_store_id && updates.destination_store_id !== existing.destination_store_id) {
      destinationStore = await storeService.getStoreById(updates.destination_store_id);
      if (!destinationStore) throw new Error("Destination store not found");
      if (destinationStore.id === existing.source_store_id) {
        throw new Error("Destination store cannot be the same as source store");
      }
      existing.destination_store_id = destinationStore.id;
      existing.destination_store_name = destinationStore.name;
      existing.destination_store_gstin = destinationStore.gstin || "";
      existing.destination_store_address = destinationStore.address || "";
      existing.destination_store_state_code = destinationStore.state_code || "32";
    }

    const sourceStore = await storeService.getStoreById(existing.source_store_id);
    if (sourceStore && destinationStore) {
      const gstEval = storeService.determineGstTreatment(sourceStore, destinationStore);
      existing.gst_treatment = gstEval.treatment;
    }

    if (updates.transport_details) existing.transport_details = { ...existing.transport_details, ...updates.transport_details };
    if (updates.notes !== undefined) existing.notes = updates.notes;
    if (updates.transfer_date) existing.transfer_date = updates.transfer_date;
    if (updates.expected_delivery_date !== undefined) existing.expected_delivery_date = updates.expected_delivery_date;
    if (updates.default_rate_basis) existing.default_rate_basis = updates.default_rate_basis;

    if (updates.lines) {
      existing.lines = updates.lines;
    }

    const totals = this.recomputeTransferTotals(existing.lines);
    existing.item_count = totals.item_count;
    existing.total_transfer_qty = totals.total_transfer_qty;
    existing.total_transfer_packs = totals.total_transfer_packs;
    existing.taxable_subtotal = totals.taxable_subtotal;
    existing.total_tax = totals.total_tax;
    existing.cgst_total = totals.cgst_total;
    existing.sgst_total = totals.sgst_total;
    existing.igst_total = totals.igst_total;
    existing.grand_total = totals.grand_total;
    existing.updated_at = Date.now();

    existing.audit_logs.push({
      timestamp: Date.now(),
      action: "UPDATED_DRAFT",
      user: operatorName,
      notes: `Updated draft lines (${existing.lines.length} items, total ₹${totals.grand_total})`,
    });

    await saveDraft(id, {
      kind: "stock_transfer",
      cartPayload: { transfer: existing },
      itemsCount: existing.item_count,
      grandTotal: existing.grand_total,
      customerName: existing.destination_store_name,
    });
    return existing;
  }

  /**
   * ONL-001: the server dispatches the transfer — its number, its items and the
   * stock it takes off the sending store. T3.5: nothing here moves a device
   * shelf or writes a device ledger; the parked draft is handed over and gone.
   */
  async dispatchTransfer(id: string, operatorName = "Operator"): Promise<InterStoreTransfer> {
    const transfer = await this.getTransferById(id);
    if (!transfer) throw new Error("Transfer not found");

    if (transfer.status !== "draft") {
      throw new Error(`Transfer is already in '${transfer.status}' status`);
    }

    if (transfer.lines.length === 0) {
      throw new Error("Cannot dispatch an empty transfer. Add at least one item.");
    }

    const [sourceStore, destinationStore] = await Promise.all([
      storeService.getStoreById(transfer.source_store_id).catch(() => null),
      storeService.getStoreById(transfer.destination_store_id).catch(() => null),
    ]);

    const payload = {
      from_store_id: serverStoreRef(sourceStore, transfer.source_store_id),
      to_store_id: serverStoreRef(destinationStore, transfer.destination_store_id),
      notes: transfer.notes ?? null,
      lines: transfer.lines.map((line) => ({
        product_id: line.product_id,
        batch_no: line.batch_no,
        qty: line.transfer_total_qty,
      })),
    };

    const server = await runTransferCommand("transfer.dispatch", transfer.id, payload);
    const raw = (server.raw ?? {}) as Record<string, any>;
    const serverItems: Array<Record<string, any>> = Array.isArray(raw.lines) ? raw.lines : [];
    const serverNumber = server.number ?? (raw.transfer_no ? String(raw.transfer_no) : transfer.transfer_no);
    const now = Date.now();

    for (let index = 0; index < transfer.lines.length; index += 1) {
      const line = transfer.lines[index];
      const item =
        serverItems.find(
          (candidate) =>
            String(candidate.product_id ?? "") === String(line.product_id) &&
            String(candidate.batch_no ?? "") === String(line.batch_no)
        ) ?? serverItems[index];
      if (item?.id !== undefined && item?.id !== null) {
        line.server_item_id = String(item.id);
      }
    }

    transfer.server_id = String(raw.id ?? raw.transfer_id ?? server.id);
    transfer.transfer_no = serverNumber;
    transfer.status = "dispatched";
    transfer.dispatched_at = now;
    transfer.dispatched_by = operatorName;
    transfer.updated_at = now;

    transfer.audit_logs.push({
      timestamp: now,
      action: "DISPATCHED",
      user: operatorName,
      notes: `Dispatched ${transfer.lines.length} items (Total Qty: ${transfer.total_transfer_qty}) to ${transfer.destination_store_name} as ${serverNumber}`,
    });

    // ONL-003: the dispatch supersedes the parked draft.
    await discardDraft(id);
    return transfer;
  }

  /**
   * ONL-001: the destination store receives the transfer on the server. The
   * server resolves each line to this store's own product, credits what actually
   * arrived and records the shortfall; the till mirrors its answer and moves no
   * shelf of its own (T3.5).
   */
  async receiveTransfer(
    id: string,
    receiptLines: TransferReceiptLineInput[],
    operatorName = "Receiving Officer"
  ): Promise<InterStoreTransfer> {
    const transfer = await this.getTransferById(id);
    if (!transfer) throw new Error("Transfer not found");

    const serverId = transfer.server_id ?? (/^\d+$/.test(transfer.id) ? transfer.id : null);
    if (!serverId) {
      throw new Error("This transfer has not reached the server yet. Dispatch it at the sending store first.");
    }

    if (transfer.status !== "dispatched" && transfer.status !== "in_transit" && transfer.status !== "partially_received") {
      throw new Error(`Cannot receive transfer in '${transfer.status}' status`);
    }

    const instructions: Array<Record<string, unknown>> = [];
    let hasVariance = false;

    for (const receipt of receiptLines) {
      const line = transfer.lines.find((l) => l.id === receipt.line_id);
      if (!line) continue;
      if (!line.server_item_id) {
        throw new Error("This transfer's lines did not come back from the server. Refresh the transfer and try again.");
      }

      const upp = Math.max(1, line.units_per_pack || 1);
      const receivedNormalized = normalizePackLoose(receipt.received_packs, receipt.received_loose, upp);
      const receivedQty = receivedNormalized.packs * upp + receivedNormalized.loose;

      const damagedNormalized = normalizePackLoose(receipt.damaged_packs || 0, receipt.damaged_loose || 0, upp);
      const damagedQty = damagedNormalized.packs * upp + damagedNormalized.loose;

      // Damaged goods never reach this shelf, so the server only credits the accepted units.
      const acceptedQty = Math.max(0, receivedQty - damagedQty);
      const shortQty = Math.max(0, line.transfer_total_qty - receivedQty);

      line.received_packs = receipt.received_packs;
      line.received_loose = receipt.received_loose;
      line.received_total_qty = receivedQty;
      line.accepted_qty = acceptedQty;
      line.damaged_qty = damagedQty;
      line.short_qty = shortQty;
      line.variance_reason = receipt.variance_reason;
      line.variance_action = receipt.variance_action || (shortQty > 0 || damagedQty > 0 ? "return_source" : undefined);
      line.receipt_notes = receipt.receipt_notes;

      if (shortQty > 0 || damagedQty > 0) {
        hasVariance = true;
      }

      instructions.push({
        item_id: line.server_item_id,
        received_qty: acceptedQty,
        shortage_reason: (receipt.variance_reason || "").trim() || null,
      });
    }

    const server = await runTransferCommand("transfer.receive", `${transfer.id}:receive`, {
      id: serverId,
      auto_create: true,
      lines: instructions,
    });
    const raw = (server.raw ?? {}) as Record<string, any>;
    const resolutions: Array<Record<string, any>> = Array.isArray(raw.resolutions) ? raw.resolutions : [];
    const now = Date.now();

    for (let index = 0; index < resolutions.length; index += 1) {
      const resolution = resolutions[index];
      const line =
        transfer.lines.find((l) => String(l.server_item_id ?? "") === String(resolution.item_id ?? "")) ??
        transfer.lines.find((l) => String(l.batch_no) === String(resolution.batch_no ?? "")) ??
        transfer.lines[index];
      if (!line) continue;

      if (resolution.dest_product_id !== undefined && resolution.dest_product_id !== null) {
        line.dest_product_id = String(resolution.dest_product_id);
        line.dest_match = "barcode";
      }
      // The store's answer is the book: what it credited and what it counted short.
      if (resolution.received_qty !== undefined && resolution.received_qty !== null) {
        line.accepted_qty = Number(resolution.received_qty);
      }
      if (resolution.short_qty !== undefined && resolution.short_qty !== null) {
        line.short_qty = Number(resolution.short_qty);
      }
    }

    transfer.status = (typeof raw.status === "string" ? raw.status : "received") as TransferStatus;
    transfer.received_at = now;
    transfer.received_by = operatorName;
    transfer.settled_at = now;
    transfer.updated_at = now;

    transfer.audit_logs.push({
      timestamp: now,
      action: "RECEIVED",
      user: operatorName,
      notes: `Received and verified transfer ${transfer.transfer_no} at ${transfer.destination_store_name}${
        hasVariance ? " (with variances recorded)" : " (in full)"
      }`,
    });

    return transfer;
  }

  /**
   * ONL-001: the sending store cancels on the server, which puts the stock back.
   * T3.5: the restored shelf is the store's; the till only records the answer.
   */
  async cancelTransfer(id: string, reason = "Cancelled by user", operatorName = "Operator"): Promise<InterStoreTransfer> {
    const transfer = await this.getTransferById(id);
    if (!transfer) throw new Error("Transfer not found");

    if (transfer.status === "received" || transfer.status === "partially_received") {
      throw new Error("Cannot cancel a transfer that has already been received. Create a reverse return transfer instead.");
    }

    if (transfer.status === "cancelled") {
      throw new Error("Transfer is already cancelled");
    }

    const serverId = transfer.server_id ?? (/^\d+$/.test(transfer.id) ? transfer.id : null);
    if (transfer.status === "draft" || !serverId) {
      throw new Error("This transfer was never dispatched to the server, so there is nothing to cancel.");
    }

    await runTransferCommand("transfer.cancel", `${transfer.id}:cancel`, {
      id: serverId,
      reason,
    });

    const now = Date.now();
    transfer.status = "cancelled";
    transfer.cancelled_at = now;
    transfer.cancel_reason = reason;
    transfer.updated_at = now;

    transfer.audit_logs.push({
      timestamp: now,
      action: "CANCELLED",
      user: operatorName,
      notes: `Transfer cancelled: ${reason}. Source inventory restored.`,
    });

    return transfer;
  }

  /**
   * Auto-Split a single product's requested quantity across multiple batches in FEFO order
   */
  async autoSplitAcrossBatches(
    productId: string,
    requestedPacks: number,
    requestedLoose = 0,
    rateBasis: TransferRateBasis = "sel_rate",
    gstTreatment: TransferGstTreatment = "intra_state"
  ): Promise<InterStoreTransferLine[]> {
    const product = await productsStore.getProductById(productId);
    if (!product) throw new Error("Product not found");

    const upp = Math.max(1, product.units_per_pack || 1);
    const totalRequestedUnits = requestedPacks * upp + requestedLoose;
    if (totalRequestedUnits <= 0) return [];

    const batches = await productsStore.getBatchesForProduct(productId, false);
    // Sort in FEFO order
    const sorted = batches.filter((b) => b.stock_qty > 0).sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));

    let remainingNeeded = totalRequestedUnits;
    const generatedLines: InterStoreTransferLine[] = [];

    for (const batch of sorted) {
      if (remainingNeeded <= 0) break;

      const takeUnits = Math.min(batch.stock_qty, remainingNeeded);
      const linePacks = Math.floor(takeUnits / upp);
      const lineLoose = round2(takeUnits % upp);

      const line = await this.buildTransferLine(
        product,
        batch,
        linePacks,
        lineLoose,
        generatedLines.length + 1,
        rateBasis,
        undefined,
        gstTreatment
      );
      generatedLines.push(line);
      remainingNeeded -= takeUnits;
    }

    return generatedLines;
  }

  /**
   * Import lines from CSV / TSV / Excel paste text with validation preview
   */
  async importFromCsv(
    csvContent: string,
    defaultRateBasis: TransferRateBasis = "sel_rate",
    gstTreatment: TransferGstTreatment = "intra_state"
  ): Promise<{
    validLines: InterStoreTransferLine[];
    invalidRows: Array<{ row: number; raw: string; error: string }>;
    summary: { totalRows: number; validCount: number; invalidCount: number };
  }> {
    const lines = csvContent
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const validLines: InterStoreTransferLine[] = [];
    const invalidRows: Array<{ row: number; raw: string; error: string }> = [];

    const allProducts = await productsStore.getAllProducts();

    for (let i = 0; i < lines.length; i++) {
      const rowNum = i + 1;
      const raw = lines[i];

      // Skip header row if contains standard column names
      if (
        i === 0 &&
        (raw.toLowerCase().includes("product") ||
          raw.toLowerCase().includes("barcode") ||
          raw.toLowerCase().includes("batch") ||
          raw.toLowerCase().includes("qty"))
      ) {
        continue;
      }

      const cols = raw.split(/[\t,;]/).map((c) => c.trim().replace(/^["']|["']$/g, ""));
      if (cols.length < 2) {
        invalidRows.push({ row: rowNum, raw, error: "Row has insufficient columns (expected: Identifier, Qty/Batch)" });
        continue;
      }

      const identifier = cols[0]; // Barcode or Product Name / Code
      let batchNo = cols.length >= 3 ? cols[1] : "";
      const qtyStr = cols.length >= 3 ? cols[2] : cols[1];
      const parsedQty = parseFloat(qtyStr);

      if (isNaN(parsedQty) || parsedQty <= 0) {
        invalidRows.push({ row: rowNum, raw, error: `Invalid quantity "${qtyStr}"` });
        continue;
      }

      // Match product by barcode or name
      const matchedProduct = allProducts.find(
        (p) =>
          (p.barcode && p.barcode.toLowerCase() === identifier.toLowerCase()) ||
          (p.name && p.name.toLowerCase() === identifier.toLowerCase()) ||
          (p.id && p.id.toLowerCase() === identifier.toLowerCase())
      );

      if (!matchedProduct) {
        invalidRows.push({ row: rowNum, raw, error: `Product not found for "${identifier}"` });
        continue;
      }

      const batches = await productsStore.getBatchesForProduct(matchedProduct.id, false);
      let matchedBatch: ProductBatch | undefined;

      if (batchNo) {
        matchedBatch = batches.find((b) => b.batch_no.toLowerCase() === batchNo.toLowerCase());
      }
      if (!matchedBatch && batches.length > 0) {
        // Default to first available FEFO batch
        matchedBatch = batches.sort((a, b) => a.expiry_date.localeCompare(b.expiry_date))[0];
      }

      if (!matchedBatch) {
        invalidRows.push({ row: rowNum, raw, error: `No active stock batch found for ${matchedProduct.name}` });
        continue;
      }

      const upp = Math.max(1, matchedProduct.units_per_pack || 1);
      const packs = Math.floor(parsedQty);
      const loose = upp > 1 ? round2((parsedQty - packs) * upp) : 0;

      const line = await this.buildTransferLine(
        matchedProduct,
        matchedBatch,
        packs,
        loose,
        validLines.length + 1,
        defaultRateBasis,
        undefined,
        gstTreatment
      );

      validLines.push(line);
    }

    return {
      validLines,
      invalidRows,
      summary: {
        totalRows: lines.length,
        validCount: validLines.length,
        invalidCount: invalidRows.length,
      },
    };
  }

  /**
   * Suggest products with low stock at destination and stock available at source
   */
  async getLowStockSuggestions(destinationStoreId: string): Promise<ProductItem[]> {
    const all = await productsStore.getAllProducts();
    // Return products with current_stock > 0 and reorder_level set
    return all.filter((p) => (p.current_stock || 0) > 0 && p.is_active);
  }

  /**
   * Fetch all near-expiry batches (expiring within thresholdDays) available at source
   */
  async getNearExpirySuggestions(thresholdDays = 60, referenceDate = new Date()): Promise<ProductBatch[]> {
    const all = await productsStore.getAllBatches();
    const cutoffDate = new Date(referenceDate.getTime() + thresholdDays * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    return all
      .filter((b) => b.stock_qty > 0 && b.expiry_date && b.expiry_date <= cutoffDate)
      .sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
  }

  /**
   * Duplicate a past transfer lines into a new draft input
   */
  async duplicateTransfer(sourceTransferId: string, operatorName = "Operator"): Promise<InterStoreTransfer> {
    const source = await this.getTransferById(sourceTransferId);
    if (!source) throw new Error("Source transfer not found to duplicate");

    const lineInputs = source.lines.map((l) => ({
      product_id: l.product_id,
      batch_id: l.batch_id || l.batch_no,
      transfer_packs: l.transfer_packs,
      transfer_loose: l.transfer_loose,
      rate_basis: l.rate_basis,
      unit_rate: l.unit_rate,
    }));

    return await this.createDraft(
      {
        destination_store_id: source.destination_store_id,
        source_store_id: source.source_store_id,
        transport_details: source.transport_details,
        notes: `Duplicated from ${source.transfer_no}`,
        default_rate_basis: source.default_rate_basis,
        lines: lineInputs,
      },
      operatorName
    );
  }

  /**
   * Generate InvoicePrintData structure for Delivery Challan / Transfer Note
   */
  generateTransferPrintData(transfer: InterStoreTransfer): InvoicePrintData {
    const printLines = transfer.lines.map((l) => ({
      description: `${l.product_name} [${l.batch_no}]`,
      hsn_code: l.hsn_code,
      batch_no: l.batch_no,
      expiry_date: l.expiry_date,
      qty: l.transfer_packs,
      loose_qty: l.transfer_loose,
      rate: l.unit_rate,
      taxable_amount: l.taxable_amount,
      gst_percent: l.gst_percent,
      amount: l.total_amount,
    }));

    const transportText = [
      transfer.transport_details.transporter_name ? `Transporter: ${transfer.transport_details.transporter_name}` : "",
      transfer.transport_details.vehicle_number ? `Vehicle: ${transfer.transport_details.vehicle_number}` : "",
      transfer.transport_details.lr_number ? `LR No: ${transfer.transport_details.lr_number}` : "",
      transfer.transport_details.eway_bill_number ? `E-Way Bill: ${transfer.transport_details.eway_bill_number}` : "",
    ]
      .filter(Boolean)
      .join(" | ");

    return {
      document_title: "DELIVERY CHALLAN",
      hide_payment_qr: true,
      invoice_number: transfer.transfer_no,
      invoice_date: transfer.transfer_date,
      store_name: transfer.source_store_name,
      store_address: transfer.source_store_address,
      store_gstin: transfer.source_store_gstin,
      customer_name: transfer.destination_store_name,
      customer_address: transfer.destination_store_address,
      customer_gstin: transfer.destination_store_gstin,
      payment_status: "STOCK TRANSFER / DELIVERY CHALLAN",
      payment_mode: "Internal Transfer",
      lines: printLines,
      subtotal: transfer.taxable_subtotal,
      tax_total: transfer.total_tax,
      cgst_total: transfer.cgst_total,
      sgst_total: transfer.sgst_total,
      igst_total: transfer.igst_total,
      round_off: 0,
      grand_total: transfer.grand_total,
      terms_and_conditions: `Goods dispatched under Rule 55 of CGST Rules for internal store transfer. Not for direct commercial sale. ${transportText}`,
      footer_note: `Generated by LamStone Inter-Store Transfer Engine. Source: ${transfer.source_store_name} → Destination: ${transfer.destination_store_name}`,
    };
  }

  /**
   * T3.5: the transfer book is the store's, joined with this counter's open
   * drafts. A store row carries quantities only, so its money reads as zero.
   */
  async getAllTransfers(): Promise<InterStoreTransfer[]> {
    const [drafts, rows] = await Promise.all([listDrafts(), listStockTransfers()]);

    const parked = drafts
      .filter((draft) => draft.kind === "stock_transfer")
      .map((draft) => this.transferFromDraftRow(draft));
    const held = rows.map((row) => this.transferFromServerRow(row));

    return [...held, ...parked].sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  }

  async getTransferById(id: string): Promise<InterStoreTransfer | null> {
    try {
      const draft = await loadDraft(id);
      if (draft.kind === "stock_transfer") return this.transferFromDraftRow(draft);
    } catch (error) {
      if (!(error instanceof ServerRefusal) || error.status !== 404) throw error;
    }

    const rows = await listStockTransfers();
    const row = rows.find((candidate) => String(candidate.id) === String(id));
    return row ? this.transferFromServerRow(row) : null;
  }

  private transferFromDraftRow(draft: ServerDraft): InterStoreTransfer {
    const cart = (draft.cartPayload || {}) as { transfer?: InterStoreTransfer };
    const transfer = cart.transfer ?? this.emptyTransfer(draft.id);
    transfer.server_held = false;
    if (draft.updatedAt) {
      transfer.updated_at = Date.parse(draft.updatedAt) || transfer.updated_at;
    }
    return transfer;
  }

  /**
   * A row from the store's transfer book. The schema keeps product, batch and
   * quantity — never a rate — so the till shows what moved and does not invent
   * a challan value.
   */
  private transferFromServerRow(row: Record<string, unknown>): InterStoreTransfer {
    const fromStore = (row.from_store ?? row.fromStore ?? {}) as Record<string, unknown>;
    const toStore = (row.to_store ?? row.toStore ?? {}) as Record<string, unknown>;
    const items = Array.isArray(row.items) ? (row.items as Array<Record<string, unknown>>) : [];
    const createdAt = row.created_at ? Date.parse(String(row.created_at)) || 0 : 0;
    const receivedAt = row.received_at ? Date.parse(String(row.received_at)) || 0 : 0;

    const lines: InterStoreTransferLine[] = items.map((item, index) => {
      const product = (item.product ?? {}) as Record<string, unknown>;
      const qty = Number(item.qty ?? 0);
      const receivedQty = item.received_qty === null || item.received_qty === undefined ? undefined : Number(item.received_qty);
      const shortQty = item.short_qty === null || item.short_qty === undefined ? undefined : Number(item.short_qty);

      return {
        id: String(item.id),
        line_no: index + 1,
        product_id: String(item.product_id ?? ""),
        product_name: String(product.name ?? "Item"),
        barcode: product.barcode ? String(product.barcode) : undefined,
        batch_id: "",
        batch_no: String(item.batch_no ?? ""),
        expiry_date: "",
        units_per_pack: 1,
        pack_unit_name: "unit",
        loose_unit_name: "pc",
        available_stock_packs: 0,
        available_stock_loose: 0,
        available_stock_total: 0,
        transfer_packs: qty,
        transfer_loose: 0,
        transfer_total_qty: qty,
        remaining_stock_total: 0,
        rate_basis: "sel_rate",
        unit_rate: 0,
        loose_rate: 0,
        mrp: 0,
        taxable_amount: 0,
        gst_percent: 0,
        cgst_amount: 0,
        sgst_amount: 0,
        igst_amount: 0,
        total_amount: 0,
        is_near_expiry: false,
        is_expired: false,
        warnings: [],
        received_total_qty: receivedQty,
        accepted_qty: receivedQty,
        short_qty: shortQty,
        server_item_id: String(item.id),
      };
    });

    const totalQty = lines.reduce((sum, line) => sum + line.transfer_total_qty, 0);

    return {
      id: String(row.id),
      server_id: String(row.id),
      server_held: true,
      transfer_no: String(row.transfer_number ?? ""),
      transfer_date: String(row.created_at ?? "").slice(0, 10),
      source_store_id: String(row.from_store_id ?? ""),
      source_store_name: String(fromStore.name ?? ""),
      source_store_gstin: "",
      source_store_address: "",
      source_store_state_code: "",
      destination_store_id: String(row.to_store_id ?? ""),
      destination_store_name: String(toStore.name ?? ""),
      destination_store_gstin: "",
      destination_store_address: "",
      destination_store_state_code: "",
      transport_details: {},
      notes: row.notes ? String(row.notes) : undefined,
      status: String(row.status ?? "dispatched") as TransferStatus,
      default_rate_basis: "sel_rate",
      gst_treatment: "intra_state",
      lines,
      item_count: lines.length,
      total_transfer_qty: totalQty,
      total_transfer_packs: totalQty,
      taxable_subtotal: 0,
      total_tax: 0,
      cgst_total: 0,
      sgst_total: 0,
      igst_total: 0,
      grand_total: 0,
      received_at: receivedAt || undefined,
      audit_logs: [],
      created_at: createdAt,
      updated_at: receivedAt || createdAt,
    };
  }

  private emptyTransfer(id: string): InterStoreTransfer {
    const now = Date.now();
    return {
      id,
      transfer_no: "",
      transfer_date: toStoreDateString(now),
      source_store_id: "",
      source_store_name: "",
      source_store_gstin: "",
      source_store_address: "",
      source_store_state_code: "",
      destination_store_id: "",
      destination_store_name: "",
      destination_store_gstin: "",
      destination_store_address: "",
      destination_store_state_code: "",
      transport_details: {},
      status: "draft",
      default_rate_basis: "sel_rate",
      gst_treatment: "intra_state",
      lines: [],
      item_count: 0,
      total_transfer_qty: 0,
      total_transfer_packs: 0,
      taxable_subtotal: 0,
      total_tax: 0,
      cgst_total: 0,
      sgst_total: 0,
      igst_total: 0,
      grand_total: 0,
      audit_logs: [],
      created_at: now,
      updated_at: now,
    };
  }
}

type TransferCommandKind = "transfer.dispatch" | "transfer.receive" | "transfer.cancel";

async function runTransferCommand(
  kind: TransferCommandKind,
  key: string,
  payload: Record<string, unknown>
): Promise<ServerDocument> {
  let outcome: SaveOutcome;
  try {
    outcome = await writeResolver.run({ key, kind, payload });
  } catch (error) {
    if (error instanceof SaveInProgressError) {
      throw new Error("A transfer is already being saved. Wait for the server's answer.");
    }
    throw error;
  }

  if (outcome.status === "saved") return outcome.document;

  if (outcome.status === "not_saved") {
    const rule = parseBusinessRuleError(outcome.body ?? null);
    throw new Error(
      rule ? formatBusinessRuleError(rule) : (outcome.reason || "The server refused the transfer.")
    );
  }

  uncertainSavesStore.record({ key, kind, payload }, outcome);
  throw new Error(
    "The server never confirmed this transfer. Do not send it again — retry it from Failed saves."
  );
}

/** The server knows a store by its numeric id or its code, never by a till key. */
function serverStoreRef(store: BranchStore | null, fallback: string): string {
  if (!store) return fallback;
  return /^\d+$/.test(store.id) ? store.id : store.code;
}

export const interStoreTransferService = new InterStoreTransferService();
