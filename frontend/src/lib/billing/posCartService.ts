import { productsStore, resolveBatchUnitsPerPack, type ProductItem, type ProductBatch } from "../masters/productsStore";
import {
  calculateLineTotals,
  calculateInvoiceTotals,
  type BillingLineInput,
  type CalculatedLine,
  type InvoiceTotals,
  type CompanyTaxMode,
} from "./billingCalculations";
import { billingBlockStore } from "../data/billingBlock";
import { storeRegistryService } from "../auth/storeRegistryService";
import { storeDeviceService } from "../auth/storeDeviceService";
// billingBlockStore replaces readOnlyMode
import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { saveProduct, updateBatch, masterWriteKey } from "../data/serverMasters";
import { connectionStore, OFFLINE_BANNER_TEXT } from "../data/connectionStore";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import type { Command } from "../data/types";
import { parseBusinessRuleError } from "../errors/businessRuleError";
import { billingTenderService, type PaymentTenderLine } from "./billingTenderService";
import { ApprovalRequiredError } from "./approvalGateService";
import {
  PharmacistConfirmationRequiredError,
  isPharmacistRefusal,
  pharmacistFields,
  type PharmacistCredential,
} from "./pharmacistGate";
import { companySettingsService } from "../settings/companySettingsService";
import { findMrpBreach, mrpCeilingEnforced } from "./mrpCeiling";
import {
  invoiceChargePayload,
  type InvoiceChargeDraft,
  type ResolvedInvoiceCharge,
} from "./invoiceCharges";
import { storeToday } from "../dateTimeUtils";

export interface PosCartLine {
  id: string;
  product: ProductItem;
  selectedBatch: ProductBatch;
  qty: number;
  loose_qty: number;
  free_qty?: number;
  free_loose_qty?: number;
  unit_price: number;
  discount_percent: number;
  discount_amount: number;
  discount_manual?: boolean;
  rate_basis: "sel_rate" | "mrp" | "ptr" | "pts" | "ptss" | "loose_rate";
  calculated: CalculatedLine;
  isNegativeStock?: boolean;
  shortageQty?: number;
  isAdhocBatch?: boolean;
  availableStockSnapshot?: number;
  price_list_applied?: boolean;
  price_list_name?: string;
  /** The rate picked on this bill's line; unset bills at the product's own. Never saved to the product. */
  gst_percent?: number;
}

/** The GST rate a line is billed at. */
export const lineGst = (line: Pick<PosCartLine, "product" | "gst_percent">): number =>
  line.gst_percent ?? line.product.gst_percent;

export interface PosPrescriptionMeta {
  patient_id?: string;
  patient_name?: string;
  patient_age?: string | number;
  patient_gender?: string;
  doctor_id?: string;
  doctor_name?: string;
  doctor_reg_no?: string;
  prescription_no?: string;
  prescription_date?: string;
}

export class PosCartService {
  private lines: PosCartLine[] = [];
  private customerId = "";
  private customerName = "Walk-in Customer";
  private customerPhone = "";
  private customerGstin = "";
  private placeOfSupply = "";
  private salespersonId = "";
  private salespersonName = "";
  private billDiscount: { type: "percent" | "amount"; value: number } = { type: "amount", value: 0 };
  private manualRoundOff: number | null = null;
  private cartGeneration = 0;
  private companyTaxMode: CompanyTaxMode = "inclusive";
  private storeState: string = "32";
  private gstType: "regular" | "composition" | "no_tax" = "regular";
  private taxModeOverride?: CompanyTaxMode | null = null;
  private gstTypeOverride?: "regular" | "composition" | "no_tax" | null = null;
  private allowTaxOverride: boolean = false;
  private isInterState = false;
  private prescriptionMeta: PosPrescriptionMeta = {};
  private priceListItems: Record<string, { rate: number; discount_percent: number; min_qty: number }> = {};
  private priceListName: string | null = null;
  /** EXP-02: income ledgers keyed below this bill, already resolved against this store's heads. */
  private charges: ResolvedInvoiceCharge[] = [];
  /** The screen's editable ledger rows; they live here too, so every cart reset clears them. */
  private chargeDrafts: InvoiceChargeDraft[] = [];

  getLines(): PosCartLine[] {
    return [...this.lines];
  }

  getCharges(): ResolvedInvoiceCharge[] {
    return [...this.charges];
  }

  getChargeDrafts(): InvoiceChargeDraft[] {
    return this.chargeDrafts.map((d) => ({ ...d }));
  }

  setChargeDrafts(drafts: InvoiceChargeDraft[]) {
    this.chargeDrafts = (drafts || []).map((d) => ({ ...d }));
  }

  getPlaceOfSupply(): string {
    return this.placeOfSupply;
  }

  /**
   * The billing screen resolves the keyed rows against the store's income heads and hands them
   * here; totals, the integrity check and the saved bill all read this one list, so the screen
   * can never show a charge the document does not carry.
   */
  setCharges(charges: ResolvedInvoiceCharge[]) {
    this.charges = (charges || []).map((c, idx) => ({ ...c, seq: idx + 1 }));
  }

  setStoreTaxSettings(config: {
    taxMode?: CompanyTaxMode;
    storeState?: string;
    gstType?: "regular" | "composition" | "no_tax";
    allowTaxOverride?: boolean;
  }) {
    if (config.taxMode) this.companyTaxMode = config.taxMode;
    if (config.storeState) this.storeState = config.storeState;
    if (config.gstType) this.gstType = config.gstType;
    if (config.allowTaxOverride !== undefined) this.allowTaxOverride = config.allowTaxOverride;
    this.recalculateAllLines();
  }

  setTaxOverride(override: {
    taxMode?: CompanyTaxMode | null;
    gstType?: "regular" | "composition" | "no_tax" | null;
  }) {
    if (override.taxMode !== undefined) this.taxModeOverride = override.taxMode;
    if (override.gstType !== undefined) this.gstTypeOverride = override.gstType;
    this.recalculateAllLines();
  }

  clearTaxOverride() {
    this.taxModeOverride = null;
    this.gstTypeOverride = null;
    this.recalculateAllLines();
  }

  getActiveTaxMode(): {
    taxMode: CompanyTaxMode;
    gstType: "regular" | "composition" | "no_tax";
    isOverridden: boolean;
    isComposition: boolean;
    isInterState: boolean;
    documentTitle: "Tax Invoice" | "Bill of Supply";
    allowOverride: boolean;
  } {
    const taxMode = this.taxModeOverride || this.companyTaxMode;
    const gstType = this.gstTypeOverride || this.gstType;
    const isComposition = gstType === "composition" || gstType === "no_tax";
    return {
      taxMode,
      gstType,
      isOverridden: Boolean(this.taxModeOverride || this.gstTypeOverride),
      isComposition,
      isInterState: this.isInterState,
      documentTitle: isComposition ? "Bill of Supply" : "Tax Invoice",
      allowOverride: this.allowTaxOverride,
    };
  }

  recalculateAllLines() {
    this.lines = this.lines.map((l) => ({
      ...l,
      calculated: this.calculateLine(l),
    }));
  }

  setCustomer(id: string, name: string, gstin = "", placeOfSupply = "", phone = "") {
    if (String(id || "") !== String(this.customerId || "")) {
      // Customer changed: drop the previous customer's negotiated rates until the
      // new price list resolves, so one customer's rates never leak into another.
      this.setPriceListPricing(null, []);
    }
    this.customerId = id;
    this.customerName = name;
    this.customerGstin = gstin;
    this.placeOfSupply = placeOfSupply;
    this.customerPhone = phone;

    // Automatically resolve place of supply and intra/inter state
    const cleanGst = (gstin || "").trim();
    const cleanPos = (placeOfSupply || "").trim();
    let destState = this.storeState;
    if (cleanGst.length >= 2 && /^\d{2}/.test(cleanGst)) {
      destState = cleanGst.slice(0, 2);
    } else if (cleanPos.length >= 2 && /^\d{2}/.test(cleanPos)) {
      destState = cleanPos.slice(0, 2);
    }
    this.isInterState = destState !== this.storeState;
    this.recalculateAllLines();
  }

  getCustomer() {
    return {
      customerId: this.customerId,
      customerName: this.customerName,
      customerPhone: this.customerPhone,
      customerGstin: this.customerGstin,
      placeOfSupply: this.placeOfSupply,
    };
  }

  /**
   * GAP-01 / SPR-010: who sold this bill. The name goes with the id because
   * the bill prints what the till showed, and the person may be renamed later.
   */
  setSalesperson(id: string, name: string) {
    this.salespersonId = id || "";
    this.salespersonName = id ? name || "" : "";
  }

  /** GAP-01 / SPR-010: who is on the bill, as the draft has to carry it. */
  getSalesperson(): { id: string; name: string } {
    return { id: this.salespersonId, name: this.salespersonName };
  }

  /** Apply a customer-specific price list. Empty items clears negotiated pricing. */
  setPriceListPricing(
    listName: string | null,
    items: Array<{ product_id: number | string; rate: number; discount_percent?: number; min_qty?: number }>
  ) {
    const map: Record<string, { rate: number; discount_percent: number; min_qty: number }> = {};
    for (const item of items || []) {
      if (!item || item.product_id === undefined || item.product_id === null) continue;
      map[String(item.product_id)] = {
        rate: Math.max(0, Number(item.rate) || 0),
        discount_percent: Math.max(0, Number(item.discount_percent) || 0),
        min_qty: Math.max(0, Number(item.min_qty) || 0),
      };
    }
    this.priceListItems = map;
    this.priceListName = listName && Object.keys(map).length > 0 ? listName : null;
    this.lines = this.lines.map((line) => {
      const base = { ...line } as Omit<PosCartLine, "calculated">;
      this.applyPriceListPricing(base);
      return { ...base, calculated: this.calculateLine(base) };
    });
  }

  getPriceListContext(): { name: string | null; productCount: number } {
    return { name: this.priceListName, productCount: Object.keys(this.priceListItems).length };
  }

  private stockBaseUnits(line: Pick<PosCartLine, "qty" | "loose_qty" | "free_qty" | "free_loose_qty" | "product" | "selectedBatch">): number {
    const unitsPerPack = resolveBatchUnitsPerPack(line.product, line.selectedBatch);
    const billed = Math.max(0, Number(line.qty) || 0);
    const loose = Math.max(0, Number(line.loose_qty) || 0);
    const free = Math.max(0, Number(line.free_qty) || 0);
    const freeLoose = Math.max(0, Number(line.free_loose_qty) || 0);
    return (billed + free) * unitsPerPack + loose + freeLoose;
  }

  private effectiveQty(line: Pick<PosCartLine, "qty" | "loose_qty" | "product" | "selectedBatch">): number {
    const unitsPerPack = resolveBatchUnitsPerPack(line.product, line.selectedBatch);
    return Math.max(0, Number(line.qty) || 0) + Math.max(0, Number(line.loose_qty) || 0) / unitsPerPack;
  }

  private baseLinePrice(line: Pick<PosCartLine, "product" | "selectedBatch">): number {
    return line.selectedBatch?.selling_rate || line.product?.sel_rate || line.product?.mrp || 0;
  }

  private applyPriceListPricing(line: Omit<PosCartLine, "calculated"> | PosCartLine): void {
    // A manually edited price always wins over the negotiated list.
    if (line.price_list_applied === false) return;

    const item = this.priceListItems[String(line.product?.id)];
    const qualifies = Boolean(item) && this.effectiveQty(line) >= item!.min_qty;

    if (item && qualifies) {
      line.unit_price = item.rate;
      if (!line.discount_manual) line.discount_percent = item.discount_percent;
      line.price_list_applied = true;
      line.price_list_name = this.priceListName || undefined;
    } else if (line.price_list_applied) {
      line.unit_price = this.baseLinePrice(line);
      if (!line.discount_manual) line.discount_percent = 0;
      line.price_list_applied = undefined;
      line.price_list_name = undefined;
    }
  }

  setBillDiscount(type: "percent" | "amount", value: number) {
    this.billDiscount = { type, value: Math.max(0, Number(value) || 0) };
  }

  getBillDiscount() {
    return { ...this.billDiscount };
  }

  setManualRoundOff(value: number | null) {
    if (value === null || value === undefined || isNaN(Number(value))) {
      this.manualRoundOff = null;
    } else {
      this.manualRoundOff = Math.round((Number(value) + Number.EPSILON) * 100) / 100;
    }
  }

  getManualRoundOff(): number | null {
    return this.manualRoundOff;
  }

  clearManualRoundOff() {
    this.manualRoundOff = null;
  }

  setCompanyTaxMode(taxMode: CompanyTaxMode) {
    this.companyTaxMode = taxMode;
  }

  setIsInterState(isInterState: boolean) {
    this.isInterState = isInterState;
    // Recalculate existing lines with new interstate setting
    this.lines = this.lines.map((l) => ({
      ...l,
      calculated: this.calculateLine(l),
    }));
  }

  getIsInterState(): boolean {
    return this.isInterState;
  }

  setPrescriptionMeta(meta: PosPrescriptionMeta) {
    this.prescriptionMeta = { ...this.prescriptionMeta, ...meta };
  }

  getPrescriptionMeta(): PosPrescriptionMeta {
    return { ...this.prescriptionMeta };
  }

  calculateLine(line: Omit<PosCartLine, "calculated">): CalculatedLine {
    const input: BillingLineInput = {
      qty: line.qty,
      loose_qty: line.loose_qty,
      units_per_pack: resolveBatchUnitsPerPack(line.product, line.selectedBatch),
      unit_price: line.unit_price,
      mrp: line.product.mrp,
      ptr: line.product.ptr,
      pts: line.product.pts,
      discount_percent: line.discount_percent,
      discount_amount: line.discount_amount,
      gst_percent: lineGst(line),
      rate_basis: line.rate_basis,
    };
    const active = this.getActiveTaxMode();
    return calculateLineTotals(input, {
      companyTaxMode: active.taxMode,
      isInterState: this.isInterState,
      storeState: this.storeState,
      gstType: active.gstType,
      placeOfSupply: this.placeOfSupply,
      customerGstin: this.customerGstin,
    });
  }

  async scanBarcodeAndAddToCart(barcode: string): Promise<{ success: boolean; line?: PosCartLine; error?: string }> {
    const product = await productsStore.findProductByBarcode(barcode);
    if (!product) {
      return { success: false, error: `Product not found for barcode: ${barcode}` };
    }

    let batch = await productsStore.getEarliestExpiringBatch(product.id);
    if (!batch) {
      // Create ad-hoc batch if product has no batches
      batch = {
        id: `batch_adhoc_${product.id}_${Date.now()}`,
        product_id: product.id,
        batch_no: "NO_BATCH",
        expiry_date: "",
        stock_qty: 0,
        mrp: product.mrp,
        selling_rate: product.sel_rate,
        purchase_rate: product.sel_rate * 0.7,
      };
    }

    return this.addProductToCart(product, batch);
  }

  addProductToCart(
    product: ProductItem,
    batch: ProductBatch,
    qty = 1,
    looseQty = 0,
    options?: { isAdhocBatch?: boolean }
  ): { success: boolean; line: PosCartLine } {
    const existingIndex = this.lines.findIndex((l) => l.product.id === product.id && l.selectedBatch.id === batch.id);

    const unitPrice = batch.selling_rate || product.sel_rate || product.mrp;
    const lineId = `line_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
    const availableStock = batch.stock_qty !== undefined ? batch.stock_qty : 0;

    if (existingIndex >= 0) {
      const existing = this.lines[existingIndex];
      const updatedQty = existing.qty + qty;
      const updatedLoose = existing.loose_qty + looseQty;
      const requestedBaseUnits = this.stockBaseUnits({
        qty: updatedQty,
        loose_qty: updatedLoose,
        free_qty: existing.free_qty,
        free_loose_qty: existing.free_loose_qty,
        product,
        selectedBatch: existing.selectedBatch,
      });

      const isNegative = requestedBaseUnits > availableStock || availableStock <= 0;
      const shortage = Math.max(0, requestedBaseUnits - Math.max(0, availableStock));

      const updatedBase: Omit<PosCartLine, "calculated"> = {
        ...existing,
        qty: updatedQty,
        loose_qty: updatedLoose,
        isNegativeStock: isNegative,
        shortageQty: shortage,
        availableStockSnapshot: availableStock,
      };
      this.applyPriceListPricing(updatedBase);
      const updatedLine: PosCartLine = {
        ...updatedBase,
        calculated: this.calculateLine(updatedBase),
      };
      this.lines[existingIndex] = updatedLine;
      return { success: true, line: updatedLine };
    }

    const unitsPerPack = resolveBatchUnitsPerPack(product, batch);
    const requestedBaseUnits = qty * unitsPerPack + looseQty;
    const isNegative = requestedBaseUnits > availableStock || availableStock <= 0;
    const shortage = Math.max(0, requestedBaseUnits - Math.max(0, availableStock));

    const baseLine: Omit<PosCartLine, "calculated"> = {
      id: lineId,
      product,
      selectedBatch: batch,
      qty,
      loose_qty: looseQty,
      free_qty: 0,
      free_loose_qty: 0,
      unit_price: unitPrice,
      discount_percent: 0,
      discount_amount: 0,
      rate_basis: "sel_rate",
      isNegativeStock: isNegative,
      shortageQty: shortage,
      isAdhocBatch: options?.isAdhocBatch || batch.batch_no === "NO_BATCH",
      availableStockSnapshot: availableStock,
    };

    this.applyPriceListPricing(baseLine);

    const newLine: PosCartLine = {
      ...baseLine,
      calculated: this.calculateLine(baseLine),
    };

    this.lines.push(newLine);
    return { success: true, line: newLine };
  }

  /**
   * Split a requested quantity across available batches in FEFO order.
   * If total stock is insufficient, the remainder is placed on the last batch (or ad-hoc batch) with negative stock flag.
   */
  addBatchesWithFefoSplit(
    product: ProductItem,
    batches: ProductBatch[],
    requestedQty: number,
    looseQty = 0
  ): { addedCount: number } {
    if (!batches || batches.length === 0) {
      const adhocBatch: ProductBatch = {
        id: `batch_adhoc_${product.id}_${Date.now()}`,
        product_id: product.id,
        batch_no: "NO_BATCH",
        expiry_date: "",
        stock_qty: 0,
        mrp: product.mrp,
        selling_rate: product.sel_rate,
        purchase_rate: product.sel_rate * 0.7,
      };
      this.addProductToCart(product, adhocBatch, requestedQty, looseQty, { isAdhocBatch: true });
      return { addedCount: 1 };
    }

    const initialUpp = resolveBatchUnitsPerPack(product, batches[0]);
    let remainingBaseUnits = requestedQty * initialUpp + Math.max(0, looseQty);
    let added = 0;

    const toPacksAndLoose = (baseUnits: number, upp: number) => ({
      packs: Math.floor(baseUnits / upp),
      loose: baseUnits % upp,
    });

    for (let i = 0; i < batches.length; i++) {
      const b = batches[i];
      const available = Math.max(0, b.stock_qty || 0);
      const batchUpp = resolveBatchUnitsPerPack(product, b);

      if (i === batches.length - 1) {
        // Last batch absorbs all remaining quantity (even if negative)
        const { packs, loose } = toPacksAndLoose(remainingBaseUnits, batchUpp);
        this.addProductToCart(product, b, packs, loose);
        added++;
        break;
      }

      if (available > 0) {
        const allocBaseUnits = Math.min(remainingBaseUnits, available);
        const { packs, loose } = toPacksAndLoose(allocBaseUnits, batchUpp);
        this.addProductToCart(product, b, packs, loose);
        remainingBaseUnits -= allocBaseUnits;
        added++;

        if (remainingBaseUnits <= 0) break;
      }
    }

    return { addedCount: added };
  }

  updateLineQuantity(lineId: string, qty: number, looseQty = 0) {
    const index = this.lines.findIndex((l) => l.id === lineId);
    if (index >= 0) {
      const line = this.lines[index];
      const newQty = Math.max(0, qty);
      const newLoose = Math.max(0, looseQty);

      line.qty = newQty;
      line.loose_qty = newLoose;
      this.refreshStockStatus(line);
      this.applyPriceListPricing(line);
      line.calculated = this.calculateLine(line);
    }
  }

  updateLineFreeQuantity(lineId: string, freeQty: number, freeLooseQty = 0) {
    const index = this.lines.findIndex((l) => l.id === lineId);
    if (index >= 0) {
      const line = this.lines[index];
      line.free_qty = Math.max(0, freeQty);
      line.free_loose_qty = Math.max(0, freeLooseQty);
      this.refreshStockStatus(line);
    }
  }

  private refreshStockStatus(line: PosCartLine) {
    // Batch stock is stored in base units; billed and free units both consume it.
    const requestedBaseUnits = this.stockBaseUnits(line);
    const available = line.selectedBatch.stock_qty !== undefined ? line.selectedBatch.stock_qty : 0;
    line.isNegativeStock = requestedBaseUnits > available || available <= 0;
    line.shortageQty = Math.max(0, requestedBaseUnits - Math.max(0, available));
  }

  updateLinePrice(
    lineId: string,
    unitPrice: number,
    rateBasis?: "sel_rate" | "mrp" | "ptr" | "pts" | "ptss" | "loose_rate"
  ) {
    const index = this.lines.findIndex((l) => l.id === lineId);
    if (index >= 0) {
      const line = this.lines[index];
      line.unit_price = Math.max(0, unitPrice);
      if (rateBasis) {
        line.rate_basis = rateBasis;
      }
      line.price_list_applied = false;
      line.price_list_name = undefined;
      line.calculated = this.calculateLine(line);
    }
  }

  updateLineGst(lineId: string, rate: number) {
    const line = this.lines.find((l) => l.id === lineId);
    if (!line) return;
    line.gst_percent = Math.max(0, Number(rate) || 0);
    line.calculated = this.calculateLine(line);
  }

  updateLineDiscount(lineId: string, percent?: number, amount?: number) {
    const index = this.lines.findIndex((l) => l.id === lineId);
    if (index >= 0) {
      const line = this.lines[index];
      if (percent !== undefined) line.discount_percent = Math.max(0, percent);
      if (amount !== undefined) line.discount_amount = Math.max(0, amount);
      line.discount_manual = true;
      line.calculated = this.calculateLine(line);
    }
  }

  async updateLineConversion(
    lineId: string,
    unitsPerPack: number,
    packName?: string,
    looseName?: string,
    persistToProductMaster = false,
    allowLoose?: boolean
  ): Promise<void> {
    const index = this.lines.findIndex((l) => l.id === lineId);
    if (index >= 0) {
      const line = this.lines[index];
      const upp = Math.max(1, Number(unitsPerPack) || 1);
      const updatedBatch: ProductBatch = {
        ...line.selectedBatch,
        units_per_pack: upp,
      };
      const updatedProduct: ProductItem = {
        ...line.product,
        units_per_pack: upp,
        unit_name: packName || line.product.unit_name || "strip",
        sub_unit_name: looseName || (upp > 1 ? "tab" : "unit"),
        allow_loose_sale: allowLoose ?? upp > 1,
      };

      line.selectedBatch = updatedBatch;
      line.product = updatedProduct;

      // Re-normalize loose qty if needed
      if (upp > 1 && line.loose_qty >= upp) {
        const extraPacks = Math.floor(line.loose_qty / upp);
        line.qty += extraPacks;
        line.loose_qty = line.loose_qty % upp;
      } else if (upp <= 1) {
        line.qty += line.loose_qty;
        line.loose_qty = 0;
      }

      const freeLoose = Math.max(0, Number(line.free_loose_qty) || 0);
      if (upp > 1 && freeLoose >= upp) {
        line.free_qty = Math.max(0, Number(line.free_qty) || 0) + Math.floor(freeLoose / upp);
        line.free_loose_qty = freeLoose % upp;
      } else if (upp <= 1) {
        line.free_qty = Math.max(0, Number(line.free_qty) || 0) + freeLoose;
        line.free_loose_qty = 0;
      }

      this.refreshStockStatus(line);
      line.calculated = this.calculateLine(line);

      if (persistToProductMaster) {
        if (!line.isAdhocBatch && updatedBatch.id) {
          await updateBatch(
            updatedProduct.id,
            updatedBatch.id,
            { units_per_pack: upp },
            { key: masterWriteKey("batch") }
          );
          await productsStore.upsertBatch(updatedBatch);
        }
        await this.saveProductToMaster(updatedProduct);
      }
    }
  }

  /** ONL-001: the master change is the server's; the cache mirrors its answer. */
  private async saveProductToMaster(product: ProductItem): Promise<void> {
    await saveProduct(
      {
        name: product.name,
        print_name: product.print_name,
        generic_name: product.generic_name,
        barcode: product.barcode ?? undefined,
        hsn_sac_code: product.hsn_sac_code,
        mrp: product.mrp,
        sel_rate: product.sel_rate,
        ptr: product.ptr,
        pts: product.pts,
        ptss: product.ptss,
        gst_percent: product.gst_percent,
        units_per_pack: product.units_per_pack,
        allow_loose_sale: product.allow_loose_sale,
        unit_name: product.unit_name,
        sub_unit_name: product.sub_unit_name,
        rack_location: product.rack_location,
        shelf_location: product.shelf_location,
        reorder_level: product.reorder_level,
      },
      { id: product.id, key: masterWriteKey("product") }
    );
    await productsStore.upsertProduct(product);
  }

  async updateLineProductAndBatch(
    lineId: string,
    productUpdates: Partial<ProductItem>,
    batchUpdates: Partial<ProductBatch>,
    persistToMaster = true
  ): Promise<void> {
    const index = this.lines.findIndex((l) => l.id === lineId);
    if (index >= 0) {
      const line = this.lines[index];

      // A rate changed on the product replaces the one picked for this line.
      if (productUpdates.gst_percent !== undefined && productUpdates.gst_percent !== line.product.gst_percent) {
        delete line.gst_percent;
      }

      // Merge product updates
      const updatedProduct: ProductItem = {
        ...line.product,
        ...productUpdates,
      };

      // Merge batch updates
      const updatedBatch: ProductBatch = {
        ...line.selectedBatch,
        ...batchUpdates,
      };

      line.product = updatedProduct;
      line.selectedBatch = updatedBatch;

      // Update unit_price if selling_rate or sel_rate was updated
      if (batchUpdates.selling_rate !== undefined) {
        line.unit_price = Math.max(0, Number(batchUpdates.selling_rate) || 0);
      } else if (productUpdates.sel_rate !== undefined) {
        line.unit_price = Math.max(0, Number(productUpdates.sel_rate) || 0);
      }

      // Recalculate line with new rate/taxes
      line.calculated = this.calculateLine(line);
      this.refreshStockStatus(line);

      if (persistToMaster) {
        await this.saveProductToMaster(updatedProduct);
        // Batch rate/expiry edits have no till door; the line keeps them for this
        // bill and the cache carries them until the batch arrives from the server.
        await productsStore.upsertBatch(updatedBatch);
      }
    }
  }

  /**
   * Point an existing line at a different catalog product and/or batch.
   *
   * This replaces both records instead of merging into them: a partial merge would
   * leave the old product's `units_per_pack`, `schedule_type` and unit names on the
   * new product, and those drive quantity, stock and Schedule H compliance.
   *
   * The billed quantity is kept as the cashier entered it, so swapping a 10-unit pack
   * for a single strip re-bases what that pack count means rather than silently
   * changing how many units leave the shelf.
   */
  async swapLineProductAndBatch(
    lineId: string,
    product: ProductItem,
    batch: ProductBatch,
    persistToMaster = false
  ): Promise<void> {
    const index = this.lines.findIndex((l) => l.id === lineId);
    if (index < 0) return;

    const line = this.lines[index];
    if (String(line.product.id) !== String(product.id)) delete line.gst_percent;
    line.product = product;
    line.selectedBatch = batch;
    // A rate the cashier typed by hand belongs to the old product as much as the new
    // one's master rate does, so only a line still priced from the master re-bases.
    if (line.price_list_applied !== false) {
      line.unit_price = this.baseLinePrice(line);
    }
    line.isAdhocBatch = batch.batch_no === "NO_BATCH";
    line.availableStockSnapshot = batch.stock_qty !== undefined ? batch.stock_qty : 0;

    const base: Omit<PosCartLine, "calculated"> = { ...line };
    this.applyPriceListPricing(base);
    this.lines[index] = { ...base, calculated: this.calculateLine(base) };
    this.refreshStockStatus(this.lines[index]);

    if (persistToMaster) {
      await this.saveProductToMaster(product);
      await productsStore.upsertBatch(batch);
    }
  }

  removeLine(lineId: string): { removedLine?: PosCartLine; index: number } {
    const idx = this.lines.findIndex((l) => l.id === lineId);
    if (idx >= 0) {
      const removed = this.lines[idx];
      this.lines.splice(idx, 1);
      return { removedLine: removed, index: idx };
    }
    return { index: -1 };
  }

  /** Puts a held line back as it was keyed; only its figures are worked out again. */
  restoreHeldLine(line: PosCartLine): void {
    const restored = { ...line };
    restored.calculated = this.calculateLine(restored);
    this.refreshStockStatus(restored);
    this.lines.push(restored);
  }

  /** Changes whenever the cart is emptied, so an undo cannot reach into the next bill. */
  getCartGeneration(): number {
    return this.cartGeneration;
  }

  restoreLine(line: PosCartLine, targetIndex?: number): void {
    if (targetIndex !== undefined && targetIndex >= 0 && targetIndex <= this.lines.length) {
      this.lines.splice(targetIndex, 0, line);
    } else {
      this.lines.push(line);
    }
  }

  moveLine(fromIndex: number, toIndex: number): boolean {
    if (fromIndex < 0 || fromIndex >= this.lines.length) return false;
    if (toIndex < 0 || toIndex >= this.lines.length) return false;
    const [moved] = this.lines.splice(fromIndex, 1);
    this.lines.splice(toIndex, 0, moved);
    return true;
  }

  hasUnsavedItems(): boolean {
    return this.lines.length > 0;
  }

  /**
   * ONL-003: the cart as the store's draft row holds it. Everything here is what
   * the cashier chose, not what the masters say, so a restored cart bills the way
   * it was typed; `applyDraftSnapshot` re-bases the master rows separately.
   */
  getDraftSnapshot(): Record<string, unknown> {
    return {
      saved_at: new Date().toISOString(),
      lines: this.lines,
      customer: this.getCustomer(),
      salesperson: { id: this.salespersonId, name: this.salespersonName },
      bill_discount: this.getBillDiscount(),
      manual_round_off: this.getManualRoundOff(),
      prescription_meta: this.getPrescriptionMeta(),
      charge_drafts: this.getChargeDrafts(),
      price_list: {
        name: this.priceListName,
        items: Object.entries(this.priceListItems).map(([product_id, item]) => ({ product_id, ...item })),
      },
      overrides: {
        tax_mode: this.taxModeOverride ?? null,
        gst_type: this.gstTypeOverride ?? null,
        is_inter_state: this.isInterState,
      },
    };
  }

  /**
   * Loads a draft the store kept. A line whose product or batch the masters no
   * longer has keeps the copy the draft carried: an unbilled cart must not lose
   * items to a master change, and the server re-checks stock and rate when the
   * invoice is actually written.
   */
  async applyDraftSnapshot(snapshot: Record<string, unknown>): Promise<{ restored: number; repriced: number }> {
    const rawLines = Array.isArray(snapshot?.lines) ? (snapshot.lines as PosCartLine[]) : [];
    const customer = (snapshot?.customer ?? {}) as Partial<ReturnType<PosCartService["getCustomer"]>>;
    const salesperson = (snapshot?.salesperson ?? {}) as { id?: string; name?: string };
    const billDiscount = (snapshot?.bill_discount ?? {}) as { type?: "percent" | "amount"; value?: number };
    const chargeDrafts = Array.isArray(snapshot?.charge_drafts)
      ? (snapshot.charge_drafts as InvoiceChargeDraft[])
      : [];
    const overrides = (snapshot?.overrides ?? {}) as {
      tax_mode?: CompanyTaxMode | null;
      gst_type?: "regular" | "composition" | "no_tax" | null;
      is_inter_state?: boolean;
    };
    const priceList = (snapshot?.price_list ?? {}) as {
      name?: string | null;
      items?: Array<{ product_id: number | string; rate: number; discount_percent?: number; min_qty?: number }>;
    };

    this.clearCart();

    let repriced = 0;
    const lines: PosCartLine[] = [];
    for (const saved of rawLines) {
      const line = { ...saved };
      const fresh = await productsStore.getProductById(String(saved?.product?.id ?? "")).catch(() => null);
      if (fresh) {
        // The master row wins for what the master owns (pack size, GST, units); the
        // cashier's rate, discount and quantity stay as they were entered.
        line.product = { ...fresh, units_per_pack: fresh.units_per_pack || line.product?.units_per_pack };
        repriced += 1;
      }
      if (line.product?.id) {
        const batchId = String(saved?.selectedBatch?.id ?? "");
        const batches = await productsStore.getBatchesForProduct(String(line.product.id), false).catch(() => []);
        line.selectedBatch = batches.find((b) => String(b.id) === batchId) ?? saved.selectedBatch;
      }
      if (!line.product || !line.selectedBatch) continue;
      line.calculated = this.calculateLine(line);
      this.refreshStockStatus(line);
      lines.push(line);
    }

    this.lines = lines;
    this.setCustomer(
      String(customer.customerId ?? ""),
      String(customer.customerName ?? "Walk-in Customer"),
      String(customer.customerGstin ?? ""),
      String(customer.placeOfSupply ?? ""),
      String(customer.customerPhone ?? "")
    );
    this.setSalesperson(String(salesperson.id ?? ""), String(salesperson.name ?? ""));

    if (billDiscount.value && Number(billDiscount.value) > 0) {
      this.setBillDiscount(billDiscount.type === "percent" ? "percent" : "amount", Number(billDiscount.value));
    }
    const roundOff = snapshot?.manual_round_off;
    this.manualRoundOff = roundOff === null || roundOff === undefined ? null : Number(roundOff);

    if (overrides.tax_mode) this.taxModeOverride = overrides.tax_mode;
    if (overrides.gst_type) this.gstTypeOverride = overrides.gst_type;
    this.isInterState = overrides.is_inter_state ?? this.isInterState;

    this.chargeDrafts = chargeDrafts;
    this.setPriceListPricing(priceList.name ?? null, priceList.items ?? []);

    return { restored: this.lines.length, repriced };
  }

  resetCart() {
    this.priceListItems = {};
    this.priceListName = null;
    this.clearCart();
  }

  clearCart() {
    this.cartGeneration += 1;
    this.lines = [];
    this.customerId = "";
    this.customerName = "Walk-in Customer";
    this.customerGstin = "";
    this.placeOfSupply = "";
    this.salespersonId = "";
    this.salespersonName = "";
    this.billDiscount = { type: "amount", value: 0 };
    this.manualRoundOff = null;
    this.prescriptionMeta = {};
    this.taxModeOverride = null;
    this.gstTypeOverride = null;
    this.charges = [];
    this.chargeDrafts = [];
  }

  addItem(product: ProductItem, batch: ProductBatch, qty = 1, looseQty = 0) {
    return this.addProductToCart(product, batch, qty, looseQty);
  }

  getTotals(): InvoiceTotals {
    const billingLines: BillingLineInput[] = this.lines.map((l) => ({
      qty: l.qty,
      loose_qty: l.loose_qty,
      units_per_pack: resolveBatchUnitsPerPack(l.product, l.selectedBatch),
      unit_price: l.unit_price,
      mrp: l.product.mrp,
      ptr: l.product.ptr,
      pts: l.product.pts,
      discount_percent: l.discount_percent,
      discount_amount: l.discount_amount,
      gst_percent: lineGst(l),
      rate_basis: l.rate_basis,
    }));

    const active = this.getActiveTaxMode();
    return calculateInvoiceTotals(
      billingLines,
      this.billDiscount,
      {
        companyTaxMode: active.taxMode,
        isInterState: this.isInterState,
        storeState: this.storeState,
        gstType: active.gstType,
        placeOfSupply: this.placeOfSupply,
        customerGstin: this.customerGstin,
      },
      this.isInterState,
      this.manualRoundOff === null,
      this.manualRoundOff,
      undefined,
      undefined,
      this.charges
    );
  }

  async finalizeInvoice(
    // The number the screen previewed. The server issues the real one, so it
    // is kept only so the caller's signature does not change.
    _invoiceNumber?: string,
    paymentModeOrPayments: string | PaymentTenderLine[] = "Cash",
    options?: {
      autoClear?: boolean;
      linesSnapshot?: PosCartLine[];
      totalsSnapshot?: InvoiceTotals;
      operatorId?: string;
      cashChange?: number;
      payments?: PaymentTenderLine[];
      /** APR-003: retry of a bill the server already refused, with its grant. */
      externalId?: string;
      approvalToken?: string;
      approvalReason?: string;
      /** PHR-004: retry of a restricted bill, with the pharmacist who vouched. */
      pharmacist?: PharmacistCredential | null;
    }
  ): Promise<{ success: boolean; invoiceId: string; invoiceNumber?: string }> {
    const block = billingBlockStore.get();
    if (block) {
      throw new Error(block.message);
    }

    // ONL-002: with no connection there is no door to save through, and the
    // cart stays exactly as it is until one returns.
    if (connectionStore.serverActionsBlocked()) {
      throw new Error(OFFLINE_BANNER_TEXT);
    }

    const linesToFinalize = options?.linesSnapshot && options.linesSnapshot.length > 0
      ? options.linesSnapshot
      : this.lines;

    if (linesToFinalize.length === 0) {
      throw new Error("Cannot finalize empty cart");
    }

    const activeStore = storeRegistryService.getActiveStore();
    if (activeStore && activeStore.is_active === false) {
      throw new Error("Cannot finalize invoice: Store is disabled by administration.");
    }

    // TAX-02: the server refuses a rate above MRP, but an offline bill never reaches it
    // before the customer leaves, so the counter holds the same ceiling here.
    if (mrpCeilingEnforced(companySettingsService.getSettings().enforce_mrp_capping)) {
      const breach = findMrpBreach(linesToFinalize);
      if (breach) {
        throw new Error(breach.message);
      }
    }

    const totals = options?.totalsSnapshot || this.getTotals();

    // Safety net: integrity check verifying invoice totals equal sum of lines
    const sumLineTotals = linesToFinalize.reduce((acc, l) => acc + (l.calculated?.total_amount || 0), 0);
    const billDiscount = totals.bill_discount_amount || 0;
    // EXP-02: a charged bill's money sits partly outside the cart lines. An assessable charge
    // is folded into the engine's line totals, so those are the ones to sum; a charge taxed at
    // its own rate stays on its own SAC row and enters through charge_total.
    const lineSum =
      this.charges.length > 0 && totals.lines && totals.lines.length === linesToFinalize.length
        ? totals.lines.reduce((acc, l) => acc + (Number(l.total_amount) || 0), 0)
        : sumLineTotals;
    const chargePayable = totals.charge_total || 0;
    const expectedNet = lineSum - billDiscount + chargePayable + (totals.round_off || 0);
    if (Math.abs(expectedNet - totals.grand_total) > 0.05) {
      throw new Error(
        `Invoice integrity violation: Line sum (₹${lineSum.toFixed(2)}) minus discount (₹${billDiscount.toFixed(2)}) plus charges (₹${chargePayable.toFixed(2)}) plus round-off (₹${(totals.round_off || 0).toFixed(2)}) does not match grand total (₹${totals.grand_total.toFixed(2)})`
      );
    }
    // A retried save reuses the identity the grant was bound to; a new bill gets
    // its own, so one approval can never settle two documents.
    const externalId =
      options?.externalId || `ext_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;

    const deviceProfile = await storeDeviceService.getDeviceProfile();
    // B8b: a sale belongs to the counter this till claimed, not to a person.
    const activeCounterId = deviceProfile?.counter_id || "Counter 01";
    const activeStoreId = String(activeStore?.id || deviceProfile?.store_id || "1");
    const activeStoreCode = String(activeStore?.code || deviceProfile?.store_code || "STORE-01");

    const resolvedPayments: PaymentTenderLine[] = Array.isArray(paymentModeOrPayments)
      ? paymentModeOrPayments
      : options?.payments && options.payments.length > 0
      ? options.payments
      : [{ mode: typeof paymentModeOrPayments === "string" ? paymentModeOrPayments : "Cash", amount: totals.grand_total }];

    // PAY-02: ₹500 handed over for a ₹210 bill settled ₹210 and ₹290 back. The
    // server reads the same way, so the till files what actually stays in the
    // drawer instead of a payment that never happened.
    const settled = billingTenderService.settleTenders(totals.grand_total, resolvedPayments);

    const primaryPaymentMode = settled.lines.length > 1
      ? "Split"
      : (settled.lines[0]?.mode || resolvedPayments[0]?.mode || (typeof paymentModeOrPayments === "string" ? paymentModeOrPayments : "Cash"));

    const activeTax = this.getActiveTaxMode();

    // ONL-001 / ONL-004: one command, one key. The resolver decides whether
    // this write is saved, refused, or still uncertain — and never sends the
    // same key twice after an unanswered attempt without asking first.
    const command: Command = {
      key: externalId,
      kind: "invoice.create",
      payload: {
        store_id: activeStoreId,
        store_code: activeStoreCode,
        external_id: externalId,
        idempotency_key: externalId,
        invoice_date: storeToday(companySettingsService.getSettings()),
        customer_id: this.customerId,
        customer_name: this.customerName,
        customer_phone: this.customerPhone,
        customer_gstin: this.customerGstin,
        place_of_supply: this.placeOfSupply,
        payment_mode: primaryPaymentMode,
        paid_amount: settled.paid,
        payments: settled.lines,
        counter_id: activeCounterId,
        tax_mode: activeTax.taxMode,
        store_state: this.storeState,
        gst_type: activeTax.gstType,
        is_composition: activeTax.isComposition,
        patient_name: this.prescriptionMeta.patient_name,
        doctor_name: this.prescriptionMeta.doctor_name,
        doctor_reg_no: this.prescriptionMeta.doctor_reg_no,
        salesperson_id: this.salespersonId,
        salesperson_name: this.salespersonName,
        bill_discount_percent: this.billDiscount?.type === "percent" ? this.billDiscount.value : 0,
        bill_discount_amount: totals.bill_discount_amount,
        manual_round_off: this.manualRoundOff,
        subtotal: totals.taxable_subtotal,
        discount_total: totals.line_discount_total + totals.bill_discount_amount,
        tax_total: totals.total_tax,
        round_off: totals.round_off,
        grand_total: totals.grand_total,
        is_inter_state: this.isInterState,
        ...(this.charges.length > 0 ? { charges: invoiceChargePayload(this.charges) } : {}),
        ...(options?.approvalToken
          ? { approval_token: options.approvalToken, approval_reason: options.approvalReason }
          : {}),
        ...pharmacistFields(options?.pharmacist),
        items: linesToFinalize.map((line) => ({
          product_id: line.product.id,
          product_name: line.product.name,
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
          gst_percent: lineGst(line),
          rate_basis: line.rate_basis,
        })),
      },
    };

    let outcome;
    try {
      outcome = await writeResolver.run(command);
    } catch (error) {
      if (error instanceof SaveInProgressError) {
        throw new Error("A bill is already being saved. Wait for the server's answer.");
      }
      throw error;
    }

    if (outcome.status === "not_saved") {
      const businessRule = parseBusinessRuleError(outcome.body ?? null);

      // The server said a threshold was crossed. Hand the caller the action
      // keys and the document identity the grant must name, so the till can
      // collect an approver PIN and send the same bill again.
      if (outcome.code === "approval_required" || businessRule?.code === "approval_required") {
        throw new ApprovalRequiredError(
          businessRule?.actions || [],
          businessRule?.reasons || {},
          externalId
        );
      }

      if (isPharmacistRefusal(outcome.code ?? "") || isPharmacistRefusal(businessRule?.code)) {
        // Nothing was written. The lines are held until a pharmacist with a
        // registration that holds says so with their own PIN.
        if (!businessRule) {
          throw new Error(outcome.reason || "This bill needs a pharmacist's confirmation.");
        }
        throw new PharmacistConfirmationRequiredError(businessRule, externalId);
      }

      throw new Error(outcome.reason || "Invoice failed to finalize.");
    }

    if (outcome.status === "needs_attention") {
      // The write may have committed. It is kept with its key so the operator
      // retries this exact command (which the server replays, not duplicates).
      uncertainSavesStore.record(command, outcome);
      throw new Error(
        "The server never confirmed this bill. Do not bill it again — retry it from Failed saves."
      );
    }

    const finalizedInvoice = outcome.document.raw;
    const finalDocNumber = outcome.document.number
      ?? (finalizedInvoice.invoice_number as string | undefined)
      ?? "";

    // The drawer is the server's: posting this bill already moved it (T3.2).

    // Reset Cart only if autoClear is not explicitly disabled
    if (options?.autoClear !== false) {
      this.clearCart();
    }

    return {
      success: true,
      invoiceId: String(outcome.document.id),
      invoiceNumber: finalDocNumber,
    };
  }
}

export const posCartService = new PosCartService();
