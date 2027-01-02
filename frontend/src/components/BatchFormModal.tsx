import React, { useEffect, useMemo, useRef, useState } from "react";
import { formatINR } from "./ui/format";
import { Combobox, type SelectOption } from "./ui/Select";
import { AlertTriangle, Check, Layers, ShieldAlert, X } from "lucide-react";
import {
  type BatchStatus,
  type ProductBatch,
  type ProductItem,
  formatExpiryDisplay,
} from "../lib/masters/productsStore";
import { companySettingsService } from "../lib/settings/companySettingsService";
import { calculateLineMargin, parseExpiryInput, purchaseRateFromMargin } from "../lib/purchases/purchaseEntryUtils";
import { useModalEscape } from "../lib/ui/modalEscapeManager";
import type { PurchaseLineItemInput } from "../lib/purchases/purchaseService";
import { GstSelect } from "./ui/GstSelect";
import { DEFAULT_GST } from "../lib/gstSlabs";
import { formatStock } from "../lib/units/formatStock";

export interface BatchFormPurchaseContext {
  supplier_name?: string;
  supplier_invoice_no?: string;
  purchase_entry_no?: string;
  purchase_date?: string;
}

export interface BatchFormSubmitData {
  product_id: string;
  batch_no: string;
  expiry_date: string;
  mfg_date?: string;
  mrp: number;
  mrp_includes_tax: boolean;
  purchase_rate: number;
  ptr?: number;
  pts?: number;
  ptss?: number;
  selling_rate: number;
  pack_qty: number;
  free_qty: number;
  stock_qty: number;
  unit_name: string;
  units_per_pack: number;
  scheme_rule?: string;
  discount_percent: number;
  gst_percent: number;
  hsn_code: string;
  manufacturer_name?: string;
  rack_location?: string;
  shelf_location?: string;
  status: BatchStatus;
  status_reason?: string;
  barcode?: string;
}

interface BatchFormModalProps {
  isOpen: boolean;
  mode: "purchase" | "masters";
  product?: ProductItem | null;
  products?: ProductItem[];
  existingBatches?: ProductBatch[];
  editingBatch?: ProductBatch | null;
  initialLine?: Partial<PurchaseLineItemInput> | null;
  initialBatchNo?: string;
  purchaseContext?: BatchFormPurchaseContext;
  manufacturerName?: string;
  onClose: () => void;
  onUseExistingBatch?: (batch: ProductBatch) => void;
  onSubmit: (data: BatchFormSubmitData) => void | Promise<void>;
}

/** Parse "10+1" into { base: 10, free: 1 }. */
export function parseSchemeRule(rule: string): { base: number; free: number } | null {
  const m = rule.trim().match(/^(\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const base = Number(m[1]);
  const free = Number(m[2]);
  if (!Number.isFinite(base) || !Number.isFinite(free) || base <= 0 || free < 0) return null;
  return { base, free };
}

function toMmYy(raw?: string): string {
  if (!raw) return "";
  const formatted = formatExpiryDisplay(raw);
  return formatted && formatted !== "-" ? formatted : raw;
}

export const BatchFormModal: React.FC<BatchFormModalProps> = ({
  isOpen,
  mode,
  product,
  products = [],
  existingBatches = [],
  editingBatch,
  initialLine,
  initialBatchNo = "",
  purchaseContext,
  manufacturerName = "",
  onClose,
  onUseExistingBatch,
  onSubmit,
}) => {
  useModalEscape(isOpen, onClose);

  const formRef = useRef<HTMLFormElement>(null);
  const batchNoRef = useRef<HTMLInputElement>(null);
  const productSelectRef = useRef<HTMLInputElement>(null);

  const settings = companySettingsService.getSettings();
  const isPharmacy = (settings.store_type || "pharmacy") === "pharmacy";
  const showBatchBarcode = Boolean(settings.enable_batch_barcodes);
  const showPts = Boolean(settings.enable_pts);
  const showPtss = Boolean(settings.enable_ptss);
  const allowPastExpiry = Boolean(settings.allow_expired_purchase);
  const defaultMargin = Number(settings.default_margin_percent) || 0;
  const defaultMrpInclTax =
    settings.default_mrp_includes_tax ?? settings.tax_mode !== "exclusive";

  const [selectedProductId, setSelectedProductId] = useState<string>(product?.id || "");
  const [productQuery, setProductQuery] = useState<string>(product?.name || "");
  const activeProduct = useMemo(() => {
    if (product) return product;
    return products.find((p) => String(p.id) === String(selectedProductId)) || null;
  }, [product, products, selectedProductId]);

  const productOptions = useMemo<SelectOption<string>[]>(
    () =>
      products.map((p) => ({
        value: String(p.id),
        label: p.name,
        detail: p.barcode || "No barcode",
      })),
    [products]
  );

  const lastBatch = useMemo(() => {
    // No product chosen means no history: another product's batch must not seed this one.
    const list = existingBatches.filter(
      (b) => activeProduct && String(b.product_id) === String(activeProduct.id)
    );
    return list[list.length - 1] || null;
  }, [existingBatches, activeProduct]);

  const [batchNo, setBatchNo] = useState("");
  const [expiryMmYy, setExpiryMmYy] = useState("");
  const [mfgDate, setMfgDate] = useState("");
  const [mrp, setMrp] = useState("");
  const [mrpIncludesTax, setMrpIncludesTax] = useState<boolean>(defaultMrpInclTax);
  const [purchaseRate, setPurchaseRate] = useState("");
  const [ptr, setPtr] = useState("");
  const [pts, setPts] = useState("");
  const [ptss, setPtss] = useState("");
  const [sellingRate, setSellingRate] = useState("");
  /** Margin driving the purchase rate; null when the rate is typed or already saved. */
  const [marginDraft, setMarginDraft] = useState<string | null>(null);
  const [packQty, setPackQty] = useState("1");
  const [freeQty, setFreeQty] = useState("0");
  const [stockQty, setStockQty] = useState("0");
  const [unitName, setUnitName] = useState("STRIP");
  const [unitsPerPack, setUnitsPerPack] = useState("10");
  const [schemeRule, setSchemeRule] = useState("");
  const [discountPercent, setDiscountPercent] = useState("0");
  const [gstPercent, setGstPercent] = useState(String(DEFAULT_GST));
  const [hsnCode, setHsnCode] = useState("");
  const [mfrName, setMfrName] = useState("");
  const [rackLocation, setRackLocation] = useState("");
  const [shelfLocation, setShelfLocation] = useState("");
  const [status, setStatus] = useState<BatchStatus>("active");
  const [initialStatus, setInitialStatus] = useState<BatchStatus>("active");
  const [statusReason, setStatusReason] = useState("");
  const [barcode, setBarcode] = useState("");
  const [duplicateBatch, setDuplicateBatch] = useState<ProductBatch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const initialProductId = product?.id || editingBatch?.product_id || "";
    setSelectedProductId(initialProductId);
    setProductQuery(
      product?.name || products.find((p) => String(p.id) === String(initialProductId))?.name || ""
    );

    const srcBatch = editingBatch || lastBatch;
    const seedBatchNo = editingBatch?.batch_no || initialLine?.batch_no || initialBatchNo || "";
    setBatchNo(seedBatchNo);
    setExpiryMmYy(
      toMmYy(editingBatch?.expiry_date || initialLine?.expiry_date || srcBatch?.expiry_date || "")
    );
    setMfgDate(
      String(editingBatch?.mfg_date || initialLine?.mfg_date || "").slice(0, 10)
    );
    setMrp(String(initialLine?.mrp ?? editingBatch?.mrp ?? srcBatch?.mrp ?? product?.mrp ?? ""));
    setMrpIncludesTax(
      initialLine?.mrp_includes_tax ?? editingBatch?.mrp_includes_tax ?? defaultMrpInclTax
    );
    const seedPurRate =
      initialLine?.purchase_rate ??
      editingBatch?.purchase_rate ??
      srcBatch?.purchase_rate ??
      product?.ptr ??
      0;
    setPurchaseRate(seedPurRate ? String(seedPurRate) : "");
    setPtr(String(initialLine?.ptr ?? product?.ptr ?? seedPurRate ?? ""));
    setPts(String(initialLine?.pts ?? product?.pts ?? ""));
    setPtss(String(initialLine?.ptss ?? product?.ptss ?? ""));
    setSellingRate(
      String(
        initialLine?.selling_rate ??
          editingBatch?.selling_rate ??
          srcBatch?.selling_rate ??
          product?.sel_rate ??
          ""
      )
    );
    // A saved cost is left as it was; only a batch without one takes the store's margin.
    setMarginDraft(
      mode === "masters" && defaultMargin > 0 && !(Number(editingBatch?.purchase_rate) > 0)
        ? String(defaultMargin)
        : null
    );
    setPackQty(String(initialLine?.pack_qty ?? 1));
    setFreeQty(String(initialLine?.free_qty ?? 0));
    setStockQty(String(editingBatch?.stock_qty ?? 0));
    setUnitName(initialLine?.unit_name || product?.unit_name || "STRIP");
    setUnitsPerPack(
      String(
        initialLine?.units_per_pack ??
          editingBatch?.units_per_pack ??
          srcBatch?.units_per_pack ??
          product?.units_per_pack ??
          1
      )
    );
    setSchemeRule(initialLine?.scheme_rule ?? editingBatch?.scheme_rule ?? srcBatch?.scheme_rule ?? "");
    setDiscountPercent(String(initialLine?.discount_percent ?? 0));
    setGstPercent(String(initialLine?.gst_percent ?? product?.gst_percent ?? DEFAULT_GST));
    setHsnCode(initialLine?.hsn_code || product?.hsn_sac_code || "");
    setMfrName(
      initialLine?.manufacturer_name ||
        editingBatch?.manufacturer_name ||
        manufacturerName ||
        ""
    );
    setRackLocation(
      initialLine?.rack_location || editingBatch?.rack_location || product?.rack_location || ""
    );
    setShelfLocation(
      initialLine?.shelf_location || editingBatch?.shelf_location || product?.shelf_location || ""
    );
    const st = (initialLine?.batch_status || editingBatch?.status || "active") as BatchStatus;
    setStatus(st);
    setInitialStatus(st);
    setStatusReason(editingBatch?.status_reason || "");
    setBarcode(initialLine?.batch_barcode || editingBatch?.barcode || "");
    setDuplicateBatch(null);
    setError(null);
    setIsSubmitting(false);

    const timer = setTimeout(() => {
      if (mode === "masters" && !product && !editingBatch) {
        productSelectRef.current?.focus();
      } else {
        batchNoRef.current?.focus();
        batchNoRef.current?.select();
      }
    }, 30);
    return () => clearTimeout(timer);
  }, [isOpen, product, editingBatch, initialLine, initialBatchNo, mode]);

  /** A product picked inside the dialog brings its own pack, prices and tax. */
  const chooseProduct = (id: string) => {
    setSelectedProductId(id);
    const chosen = products.find((p) => String(p.id) === id);
    const history = existingBatches.filter((b) => String(b.product_id) === id);
    const latest = history[history.length - 1];
    const price = (value: unknown) => (Number(value) > 0 ? String(value) : "");
    setMrp(price(latest?.mrp ?? chosen?.mrp));
    setSellingRate(price(latest?.selling_rate ?? chosen?.sel_rate));
    setPurchaseRate(price(latest?.purchase_rate ?? chosen?.ptr));
    setPtr(price(chosen?.ptr));
    setPts(price(chosen?.pts));
    setPtss(price(chosen?.ptss));
    setUnitName(chosen?.unit_name || "STRIP");
    setUnitsPerPack(String(latest?.units_per_pack ?? chosen?.units_per_pack ?? 1));
    setGstPercent(String(chosen?.gst_percent ?? DEFAULT_GST));
    setHsnCode(chosen?.hsn_sac_code || "");
    setRackLocation(chosen?.rack_location || "");
    setShelfLocation(chosen?.shelf_location || "");
  };

  // Duplicate batch check when adding a new batch
  useEffect(() => {
    if (!isOpen || editingBatch || !activeProduct) {
      setDuplicateBatch(null);
      return;
    }
    const clean = batchNo.trim().toLowerCase();
    if (!clean) {
      setDuplicateBatch(null);
      return;
    }
    const found = existingBatches.find(
      (b) =>
        String(b.product_id) === String(activeProduct.id) &&
        b.batch_no.trim().toLowerCase() === clean
    );
    setDuplicateBatch(found || null);
  }, [batchNo, existingBatches, activeProduct, editingBatch, isOpen]);

  // Auto-prefill free_qty when scheme_rule or pack_qty changes
  const applySchemeToFree = (rule: string, qtyVal: string) => {
    const parsed = parseSchemeRule(rule);
    const q = Number(qtyVal) || 0;
    if (parsed && q >= parsed.base) {
      const calcFree = Math.floor(q / parsed.base) * parsed.free;
      setFreeQty(String(calcFree));
    }
  };

  if (!isOpen) return null;

  const numSellingRate = Number(sellingRate) || 0;
  const autoRate =
    marginDraft === null || marginDraft.trim() === ""
      ? null
      : purchaseRateFromMargin(numSellingRate, Number(marginDraft), Number(gstPercent) || 0, mrpIncludesTax);
  const purchaseRateValue = marginDraft === null ? purchaseRate : autoRate === null ? "" : String(autoRate);
  const numPurchaseRate = Number(purchaseRateValue) || 0;
  const numPackQty = Math.max(0, Number(packQty) || 0);
  const numFreeQty = Math.max(0, Number(freeQty) || 0);
  const effectivePurchaseRate =
    numPackQty + numFreeQty > 0
      ? (numPurchaseRate * numPackQty) / (numPackQty + numFreeQty)
      : numPurchaseRate;

  const margin = calculateLineMargin(
    effectivePurchaseRate,
    numSellingRate,
    Number(gstPercent) || 0,
    mrpIncludesTax
  );

  const lastRate = lastBatch?.purchase_rate ? Number(lastBatch.purchase_rate) : 0;
  const rateVariancePct =
    lastRate > 0 && numPurchaseRate > 0
      ? Math.round(((numPurchaseRate - lastRate) / lastRate) * 100)
      : 0;
  const hasLargeVariance = Math.abs(rateVariancePct) >= 15;

  const submitForm = async () => {
    if (!activeProduct) {
      setError("Select a product first.");
      return;
    }
    const cleanBatchNo = batchNo.trim().toUpperCase();
    if (!cleanBatchNo) {
      setError("Batch number is required.");
      batchNoRef.current?.focus();
      return;
    }
    if (duplicateBatch && !editingBatch) {
      setError(
        `Batch ${duplicateBatch.batch_no} already exists for this product. Use the existing batch or change the batch number.`
      );
      return;
    }

    const parsedExp = parseExpiryInput(expiryMmYy);
    if (!parsedExp.isValid || !parsedExp.isoDate) {
      setError(parsedExp.error || "Enter a valid expiry date (MM/YY).");
      return;
    }
    if (parsedExp.isExpired && !allowPastExpiry) {
      setError("Expiry date cannot be in the past.");
      return;
    }

    if (marginDraft && !(Number(marginDraft) >= 0 && Number(marginDraft) < 100)) {
      setError("Margin must be 0 or more and below 100%.");
      return;
    }

    if (status !== initialStatus && !statusReason.trim()) {
      setError("Enter a reason when changing batch status.");
      return;
    }

    const numMrp = Number(mrp) || 0;
    if (numSellingRate > 0 && numMrp > 0 && numSellingRate > numMrp) {
      setError("Selling rate cannot exceed MRP.");
      return;
    }

    setError(null);
    setIsSubmitting(true);
    try {
      await onSubmit({
        product_id: String(activeProduct.id),
        batch_no: cleanBatchNo,
        expiry_date: parsedExp.isoDate,
        mfg_date: mfgDate.trim() || undefined,
        mrp: numMrp,
        mrp_includes_tax: mrpIncludesTax,
        purchase_rate: numPurchaseRate,
        ptr: Number(ptr) || numPurchaseRate,
        pts: showPts && pts ? Number(pts) : undefined,
        ptss: showPtss && ptss ? Number(ptss) : undefined,
        selling_rate: numSellingRate || numMrp,
        pack_qty: numPackQty,
        free_qty: numFreeQty,
        stock_qty: Number(stockQty) || 0,
        unit_name: unitName.trim().toUpperCase() || "STRIP",
        units_per_pack: Math.max(1, Math.trunc(Number(unitsPerPack) || 1)),
        scheme_rule: schemeRule.trim() || undefined,
        discount_percent: Number(discountPercent) || 0,
        gst_percent: Number(gstPercent) || 0,
        hsn_code: hsnCode.trim(),
        manufacturer_name: mfrName.trim() || undefined,
        rack_location: rackLocation.trim() || undefined,
        shelf_location: shelfLocation.trim() || undefined,
        status,
        status_reason: statusReason.trim() || undefined,
        barcode: showBatchBarcode && barcode.trim() ? barcode.trim() : undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save batch.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      submitForm();
      return;
    }
  };

  const purchaseRef =
    purchaseContext ||
    (editingBatch?.purchase_entry_no || editingBatch?.supplier_name
      ? {
          supplier_name: editingBatch.supplier_name,
          supplier_invoice_no: editingBatch.supplier_invoice_no,
          purchase_entry_no: editingBatch.purchase_entry_no,
          purchase_date: editingBatch.purchase_date,
        }
      : null);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
      <div className="w-full max-w-2xl rounded-xl bg-surface shadow-2xl border border-line overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5 bg-surface-subtle">
          <div className="flex items-center gap-2.5 min-w-0">
            <Layers className="h-5 w-5 text-accent shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-ink truncate">
                  {editingBatch ? "Edit Batch" : "Add Batch"}
                  {activeProduct ? ` — ${activeProduct.name}` : ""}
                </h3>
                {isPharmacy && activeProduct?.schedule_type && activeProduct.schedule_type !== "NONE" && (
                  <span className="rounded bg-warn-bg px-1.5 py-0.5 text-xs font-semibold text-warn border border-warn-line shrink-0">
                    Schedule {activeProduct.schedule_type}
                  </span>
                )}
              </div>
              <p className="text-xs text-ink-3">
                Enter to advance · Ctrl+Enter to save · Esc to cancel
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-ink-3 hover:text-ink-2">
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          ref={formRef}
          onSubmit={(e) => {
            e.preventDefault();
            submitForm();
          }}
          onKeyDown={handleKeyDown}
          className="p-5 space-y-3 text-xs max-h-[80vh] overflow-y-auto"
        >
          {error && (
            <div className="flex items-center gap-2 rounded-lg bg-danger-bg p-2.5 text-danger border border-danger-line">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {duplicateBatch && !editingBatch && (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-warn-bg p-2.5 text-warn border border-warn-line">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-warn" />
                <span>
                  Batch <strong>{duplicateBatch.batch_no}</strong> already exists (Stock:{" "}
                  {formatStock(duplicateBatch.stock_qty, duplicateBatch.units_per_pack || Number(unitsPerPack))}, Exp: {toMmYy(duplicateBatch.expiry_date)}).
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {onUseExistingBatch && (
                  <button
                    type="button"
                    onClick={() => onUseExistingBatch(duplicateBatch)}
                    className="rounded bg-surface px-2.5 py-1 text-xs font-semibold text-ink hover:bg-surface-hover border border-line"
                  >
                    Use Existing Batch
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setBatchNo("");
                    batchNoRef.current?.focus();
                  }}
                  className="rounded border border-warn-line bg-surface px-2.5 py-1 text-xs font-semibold text-warn hover:bg-warn-bg"
                >
                  Change Batch No
                </button>
              </div>
            </div>
          )}

          {(hasLargeVariance || margin.isNegative) && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg bg-warn-bg px-3 py-2 text-xs text-warn border border-warn-line">
              {hasLargeVariance && (
                <span>
                  Rate differs by <strong>{rateVariancePct > 0 ? `+${rateVariancePct}%` : `${rateVariancePct}%`}</strong> vs last batch ({formatINR(lastRate)}).
                </span>
              )}
              {margin.isNegative && (
                <span className="font-semibold text-danger">
                  Negative margin ({margin.marginPercent.toFixed(1)}%) — selling below effective cost ({formatINR(effectivePurchaseRate)}).
                </span>
              )}
            </div>
          )}

          {mode === "masters" && !product && (
            <div>
              <label htmlFor="batch-modal-product" className="font-semibold text-ink block mb-1">
                Product *
              </label>
              <Combobox
                id="batch-modal-product"
                inputRef={productSelectRef}
                size="sm"
                value={activeProduct ? String(activeProduct.id) : null}
                query={productQuery}
                onQueryChange={setProductQuery}
                onChange={(id) => {
                  if (id === null) {
                    setSelectedProductId("");
                    return;
                  }
                  chooseProduct(id);
                }}
                options={productOptions}
                placeholder="Search product name or barcode..."
                emptyText="No products match"
              />
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label htmlFor="batch-modal-batch-no" className="font-semibold text-ink block mb-1">
                Batch No *
              </label>
              <input
                id="batch-modal-batch-no"
                ref={batchNoRef}
                type="text"
                required
                value={batchNo}
                onChange={(e) => setBatchNo(e.target.value)}
                placeholder="B1024"
                className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono uppercase text-ink focus:border-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="batch-modal-expiry" className="font-semibold text-ink block mb-1">
                Expiry (MM/YY) *
              </label>
              <input
                id="batch-modal-expiry"
                type="text"
                required
                value={expiryMmYy}
                onChange={(e) => setExpiryMmYy(e.target.value)}
                placeholder="12/28"
                className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono text-ink focus:border-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="batch-modal-mfg" className="font-semibold text-ink block mb-1">
                Mfg Date
              </label>
              <input
                id="batch-modal-mfg"
                type="date"
                value={mfgDate}
                onChange={(e) => setMfgDate(e.target.value)}
                className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono text-ink focus:border-accent focus:outline-none"
              />
            </div>
          </div>

          <div className={`grid gap-3 ${mode === "masters" ? "grid-cols-5" : "grid-cols-4"}`}>
            <div>
              <label htmlFor="batch-modal-mrp" className="font-semibold text-ink block mb-1">
                MRP (₹) *
              </label>
              <input
                id="batch-modal-mrp"
                type="number"
                step="0.01"
                min="0"
                required
                value={mrp}
                onChange={(e) => {
                  // On a purchase the selling rate follows the MRP until it is typed differently.
                  if (mode !== "masters" && (!Number(sellingRate) || Number(sellingRate) === Number(mrp))) {
                    setSellingRate(e.target.value);
                  }
                  setMrp(e.target.value);
                }}
                className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono text-ink focus:border-accent focus:outline-none"
              />
              <label className="mt-1 inline-flex items-center gap-1.5 text-xs text-ink-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={mrpIncludesTax}
                  onChange={(e) => setMrpIncludesTax(e.target.checked)}
                  className="rounded border-line text-accent"
                />
                <span>MRP includes tax</span>
              </label>
            </div>
            <div>
              <label htmlFor="batch-modal-pur-rate" className="font-semibold text-ink block mb-1">
                Purchase Rate (₹) *
              </label>
              <input
                id="batch-modal-pur-rate"
                type="number"
                step="0.01"
                min="0"
                required
                value={purchaseRateValue}
                onChange={(e) => {
                  setMarginDraft(null);
                  setPurchaseRate(e.target.value);
                }}
                className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono text-ink focus:border-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="batch-modal-sel-rate" className="font-semibold text-ink block mb-1">
                Selling Rate (₹) *
              </label>
              <input
                id="batch-modal-sel-rate"
                type="number"
                step="0.01"
                min="0"
                required
                value={sellingRate}
                onChange={(e) => setSellingRate(e.target.value)}
                className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono text-ink focus:border-accent focus:outline-none"
              />
            </div>
            {mode === "masters" && (
              <div>
                <label htmlFor="batch-modal-margin" className="font-semibold text-ink block mb-1">
                  Margin (%)
                </label>
                <input
                  id="batch-modal-margin"
                  type="number"
                  step="any"
                  min="0"
                  value={
                    marginDraft ??
                    (numPurchaseRate > 0 && numSellingRate > 0 ? String(margin.marginPercent) : "")
                  }
                  onChange={(e) => {
                    // Clearing the box keeps the rate it had worked out.
                    if (e.target.value === "") setPurchaseRate(purchaseRateValue);
                    setMarginDraft(e.target.value === "" ? null : e.target.value);
                  }}
                  className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono text-ink focus:border-accent focus:outline-none"
                />
                {defaultMargin > 0 && marginDraft !== String(defaultMargin) && (
                  <button
                    type="button"
                    onClick={() => setMarginDraft(String(defaultMargin))}
                    className="mt-1 text-xs text-accent hover:underline"
                  >
                    Use default {defaultMargin}%
                  </button>
                )}
              </div>
            )}
            <div>
              <label htmlFor="batch-modal-scheme" className="font-semibold text-ink block mb-1">
                Scheme (e.g. 10+1)
              </label>
              <input
                id="batch-modal-scheme"
                type="text"
                value={schemeRule}
                onChange={(e) => {
                  setSchemeRule(e.target.value);
                  applySchemeToFree(e.target.value, packQty);
                }}
                placeholder="10+1"
                className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono text-ink focus:border-accent focus:outline-none"
              />
            </div>
          </div>

          {(showPts || showPtss) && (
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="font-semibold text-ink block mb-1">PTR (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={ptr}
                  onChange={(e) => setPtr(e.target.value)}
                  className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              {showPts && (
                <div>
                  <label className="font-semibold text-ink block mb-1">PTS (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={pts}
                    onChange={(e) => setPts(e.target.value)}
                    className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
              )}
              {showPtss && (
                <div>
                  <label className="font-semibold text-ink block mb-1">PTSS (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={ptss}
                    onChange={(e) => setPtss(e.target.value)}
                    className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-4 gap-3">
            {mode === "purchase" ? (
              <>
                <div>
                  <label htmlFor="batch-modal-qty" className="font-semibold text-ink block mb-1">
                    Qty ({unitName})
                  </label>
                  <input
                    id="batch-modal-qty"
                    type="number"
                    min="0"
                    value={packQty}
                    onChange={(e) => {
                      setPackQty(e.target.value);
                      applySchemeToFree(schemeRule, e.target.value);
                    }}
                    className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="batch-modal-free" className="font-semibold text-ink block mb-1">
                    Free Qty
                  </label>
                  <input
                    id="batch-modal-free"
                    type="number"
                    min="0"
                    value={freeQty}
                    onChange={(e) => setFreeQty(e.target.value)}
                    className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="batch-modal-unit" className="font-semibold text-ink block mb-1">
                    Unit
                  </label>
                  <input
                    id="batch-modal-unit"
                    type="text"
                    value={unitName}
                    onChange={(e) => setUnitName(e.target.value.toUpperCase())}
                    className="w-full rounded border border-line px-2.5 py-1.5 text-xs uppercase"
                  />
                </div>
                <div>
                  <label htmlFor="batch-modal-upp" className="font-semibold text-ink block mb-1">
                    Pack Size
                  </label>
                  <input
                    id="batch-modal-upp"
                    type="number"
                    min="1"
                    value={unitsPerPack}
                    onChange={(e) => setUnitsPerPack(e.target.value)}
                    className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
              </>
            ) : (
              <>
                <div>
                  <label className="font-semibold text-ink block mb-1">Stock Qty (Base Units)</label>
                  <input
                    type="number"
                    min="0"
                    value={stockQty}
                    onChange={(e) => setStockQty(e.target.value)}
                    readOnly={Boolean(editingBatch)}
                    title={editingBatch ? "Change quantity with a stock adjustment" : undefined}
                    className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono read-only:bg-canvas read-only:text-ink-2"
                  />
                  {Number(unitsPerPack) > 1 && (
                    <p className="mt-0.5 text-xs text-ink-3">= {formatStock(stockQty, Number(unitsPerPack))} strips.tabs</p>
                  )}
                </div>
                <div>
                  <label className="font-semibold text-ink block mb-1">Pack Size</label>
                  <input
                    type="number"
                    min="1"
                    value={unitsPerPack}
                    onChange={(e) => setUnitsPerPack(e.target.value)}
                    className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="font-semibold text-ink block mb-1">Rack</label>
                  <input
                    type="text"
                    value={rackLocation}
                    onChange={(e) => setRackLocation(e.target.value)}
                    className="w-full rounded border border-line px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="font-semibold text-ink block mb-1">Shelf</label>
                  <input
                    type="text"
                    value={shelfLocation}
                    onChange={(e) => setShelfLocation(e.target.value)}
                    className="w-full rounded border border-line px-2.5 py-1.5 text-xs"
                  />
                </div>
              </>
            )}
          </div>

          <div className="grid grid-cols-4 gap-3">
            {mode === "purchase" && (
              <div>
                <label className="font-semibold text-ink block mb-1">Discount (%)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={discountPercent}
                  onChange={(e) => setDiscountPercent(e.target.value)}
                  className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
            )}
            <div>
              <label className="font-semibold text-ink block mb-1">GST (%)</label>
              <GstSelect
                value={gstPercent}
                onChange={(rate) => setGstPercent(String(rate))}
                disabled={mode === "masters"}
                title={mode === "masters" ? "Set on the product" : undefined}
                className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono disabled:bg-canvas disabled:text-ink-2"
              />
            </div>
            <div>
              <label className="font-semibold text-ink block mb-1">HSN</label>
              <input
                type="text"
                value={hsnCode}
                onChange={(e) => setHsnCode(e.target.value)}
                readOnly={mode === "masters"}
                title={mode === "masters" ? "Set on the product" : undefined}
                className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono read-only:bg-canvas read-only:text-ink-2"
              />
            </div>
            <div>
              <label className="font-semibold text-ink block mb-1">Manufacturer</label>
              <input
                type="text"
                value={mfrName}
                onChange={(e) => setMfrName(e.target.value)}
                placeholder="Company"
                className="w-full rounded border border-line px-2.5 py-1.5 text-xs"
              />
            </div>
          </div>

          {mode === "purchase" && (
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="font-semibold text-ink block mb-1">Rack / Location</label>
                <input
                  type="text"
                  value={rackLocation}
                  onChange={(e) => setRackLocation(e.target.value)}
                  placeholder="R-01"
                  className="w-full rounded border border-line px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="font-semibold text-ink block mb-1">Shelf</label>
                <input
                  type="text"
                  value={shelfLocation}
                  onChange={(e) => setShelfLocation(e.target.value)}
                  placeholder="S-02"
                  className="w-full rounded border border-line px-2.5 py-1.5 text-xs"
                />
              </div>
              {showBatchBarcode && (
                <div>
                  <label className="font-semibold text-ink block mb-1">Batch Barcode</label>
                  <input
                    type="text"
                    value={barcode}
                    onChange={(e) => setBarcode(e.target.value)}
                    placeholder="Optional batch barcode"
                    className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
              )}
            </div>
          )}

          {mode === "masters" && showBatchBarcode && (
            <div>
              <label className="font-semibold text-ink block mb-1">Batch Barcode</label>
              <input
                type="text"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder="Optional batch barcode"
                className="w-full rounded border border-line px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 pt-1">
            <div>
              <label htmlFor="batch-modal-status" className="font-semibold text-ink block mb-1">
                Batch Status
              </label>
              <select
                id="batch-modal-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as BatchStatus)}
                className="w-full rounded border border-line px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
              >
                <option value="active">Active</option>
                <option value="blocked">Blocked (Cannot Bill)</option>
                <option value="quarantined">Quarantined (Cannot Bill)</option>
                <option value="expired">Expired (Cannot Bill)</option>
              </select>
            </div>
            <div>
              <label htmlFor="batch-modal-status-reason" className="font-semibold text-ink block mb-1">
                Status Reason {status !== initialStatus ? "*" : "(Optional)"}
              </label>
              <input
                id="batch-modal-status-reason"
                type="text"
                value={statusReason}
                onChange={(e) => setStatusReason(e.target.value)}
                placeholder="Reason for status change (audited)"
                className="w-full rounded border border-line px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
              />
            </div>
          </div>

          {purchaseRef && (
            <div className="rounded-lg bg-surface-subtle border border-line px-3 py-2 text-xs text-ink-2 flex flex-wrap gap-x-4 gap-y-1">
              <span className="font-semibold text-ink">Purchase Ref (Read-Only):</span>
              {purchaseRef.supplier_name && <span>Supplier: {purchaseRef.supplier_name}</span>}
              {purchaseRef.supplier_invoice_no && <span>Bill No: {purchaseRef.supplier_invoice_no}</span>}
              {purchaseRef.purchase_entry_no && <span>Entry: {purchaseRef.purchase_entry_no}</span>}
              {purchaseRef.purchase_date && <span>Date: {purchaseRef.purchase_date}</span>}
            </div>
          )}

          <div className="flex items-center justify-between pt-3 border-t border-line">
            <div className="text-xs text-ink-3 font-mono">
              Eff. Rate: {formatINR(effectivePurchaseRate)} · Margin: {margin.marginPercent.toFixed(1)}%
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-line bg-surface px-4 py-1.5 font-semibold text-ink hover:bg-surface-subtle"
              >
                Cancel (Esc)
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="flex items-center gap-1.5 rounded-lg bg-accent px-4 py-1.5 font-semibold text-accent-ink shadow-xs hover:bg-accent-hover disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                <span>{isSubmitting ? "Saving..." : "Save Batch (Ctrl+Enter)"}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
