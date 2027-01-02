import React, { useState, useEffect, useRef } from "react";
import { formatINR } from "../components/ui/format";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowUpFromLine,
  Search,
  Plus,
  XCircle,
  CheckCircle,
  AlertCircle,
  Truck,
  RefreshCw,
  ChevronDown,
  Printer,
} from "lucide-react";
import {
  purchaseReturnService,
  type PurchaseReturnRecord,
  type PurchaseReturnInput,
  type PurchaseReturnLineInput,
  type PurchaseReturnReason,
  type PurchaseReturnSettlement,
} from "../lib/purchases/purchaseReturnService";
import { purchaseService } from "../lib/purchases/purchaseService";
import { printingEngine, type DebitNotePrintData } from "../lib/printing/printingEngine";
import { companySettingsService } from "../lib/settings/companySettingsService";
import { PrintPreviewModal } from "../components/PrintPreviewModal";
import { useModalEscape } from "../lib/ui/modalEscapeManager";
import { formatExpiryDisplay } from "../lib/masters/productsStore";

const RETURN_REASONS: { value: PurchaseReturnReason; label: string }[] = [
  { value: "expired", label: "Expired" },
  { value: "damaged", label: "Damaged" },
  { value: "near_expiry", label: "Near Expiry" },
  { value: "wrong_supply", label: "Wrong Supply" },
  { value: "excess", label: "Excess Stock" },
  { value: "other", label: "Other" },
];

// The debit note prices one returned quantity with `purchase_rate` and takes that same quantity out
// of batch stock, while an inward bill is keyed in packs — both have to be in base units here.
function baseUnitsOf(item: any): number {
  if (item.total_units != null) return Number(item.total_units);
  const packs = Number(item.pack_qty ?? item.qty ?? item.quantity ?? 0);
  if (item.pack_qty != null || item.units_per_pack != null) {
    return packs * Number(item.units_per_pack || 1) + Number(item.loose_qty || 0);
  }
  return packs;
}

function unitRateOf(item: any, units: number): number {
  // Worked from the line's own taxable value: the stored per-unit cost is rounded to paise,
  // and 15 of a rounded ₹1.49 is not the ₹22.40 that was billed.
  if (units > 0 && Number(item.taxable_amount) > 0) return Number(item.taxable_amount) / units;
  const perUnit = Number(item.effective_unit_cost || 0);
  if (perUnit > 0) return perUnit;
  const taxable = Number(item.taxable_amount || 0);
  if (units > 0 && taxable > 0) return taxable / units;
  return Number(item.purchase_rate || item.rate || 0);
}

interface PurchaseDoc {
  id: string;
  purchase_number: string;
  supplier_id?: string;
  supplier_name: string;
  supplier_gstin?: string;
  supplier_invoice_no?: string;
  purchase_date: string;
  grand_total?: number;
  subtotal?: number;
  tax_total?: number;
  round_off?: number;
  lines?: any[];
}

interface ReturnLineState {
  product_id: string;
  product_name: string;
  hsn_code?: string;
  batch_id: string;
  batch_no: string;
  expiry_date?: string;
  purchased_qty: number;
  purchase_rate: number;
  gst_percent: number;
  reason: PurchaseReturnReason;
  return_qty: number;
  selected: boolean;
}

export const PurchaseReturnPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const prefilledPurchaseId = searchParams.get("purchaseId");

  // --- List state ---
  const [returns, setReturns] = useState<PurchaseReturnRecord[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [listSearch, setListSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  // --- Form state ---
  const [isFormOpen, setIsFormOpen] = useState(false);
  useModalEscape(isFormOpen, () => setIsFormOpen(false));
  const [formStep, setFormStep] = useState<"purchase_search" | "line_selection" | "settlement">("purchase_search");

  // Step 1
  const [purchaseSearchQuery, setPurchaseSearchQuery] = useState("");
  const [purchaseSearchResults, setPurchaseSearchResults] = useState<PurchaseDoc[]>([]);
  const [allPurchases, setAllPurchases] = useState<PurchaseDoc[]>([]);
  const [selectedPurchase, setSelectedPurchase] = useState<PurchaseDoc | null>(null);
  const [returnLines, setReturnLines] = useState<ReturnLineState[]>([]);

  // Step 3
  const [settlementType, setSettlementType] = useState<PurchaseReturnSettlement>("credit_adjust");
  const [refundMode, setRefundMode] = useState<"Cash" | "Bank Transfer" | "UPI">("Cash");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  // Print Preview Modal State
  const [previewModalState, setPreviewModalState] = useState<{
    isOpen: boolean;
    data: DebitNotePrintData | null;
    title?: string;
  }>({
    isOpen: false,
    data: null,
  });

  // Toast
  const [toast, setToast] = useState<{ msg: string; type: "success" | "error" } | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);

  // ── Load data ─────────────────────────────────────────────────────────────────
  const loadList = async () => {
    setListLoading(true);
    try {
      const all = await purchaseReturnService.getPurchaseReturns();
      setReturns(all.sort((a, b) => b.created_at - a.created_at));
      setListError(null);
    } catch (err: any) {
      // The register is the store's book; unread is not the same as empty.
      setReturns([]);
      setListError(err?.message ?? "The store could not be reached.");
    } finally {
      setListLoading(false);
    }
  };

  const loadPurchases = async () => {
    // A bill taken at another counter, or imported from the old panel, is only on the store, so the
    // picker reads the store's inward book — this machine keeps no copy to fall back on.
    try {
      setAllPurchases(await purchaseReturnService.getOriginalBills());
    } catch (err: any) {
      showToast(err?.message ?? "The store could not be reached.", "error");
    }
  };

  useEffect(() => {
    loadList();
    loadPurchases();
  }, []);

  // Auto-open form if purchaseId passed via URL
  useEffect(() => {
    if (prefilledPurchaseId) {
      openFormForPurchaseId(prefilledPurchaseId);
    }
  }, [prefilledPurchaseId]);

  const showToast = (msg: string, type: "success" | "error" = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 6000);
  };

  // ── Form helpers ──────────────────────────────────────────────────────────────
  const openForm = () => {
    setIsFormOpen(true);
    setFormStep("purchase_search");
    setPurchaseSearchQuery("");
    setPurchaseSearchResults([]);
    setSelectedPurchase(null);
    setReturnLines([]);
    setSettlementType("credit_adjust");
    setNotes("");
    setTimeout(() => searchRef.current?.focus(), 100);
  };

  const openFormForPurchaseId = async (purchaseId: string) => {
    openForm();
    const docs = await purchaseReturnService.getOriginalBills();
    const found = docs.find((d) => d.id === purchaseId);
    if (found) {
      await selectPurchase(found);
    }
  };

  // ── Purchase search ───────────────────────────────────────────────────────────
  const handlePurchaseSearch = (q: string) => {
    setPurchaseSearchQuery(q);
    if (q.trim().length < 2) {
      setPurchaseSearchResults([]);
      return;
    }
    const ql = q.toLowerCase();
    const results = allPurchases
      .filter(
        (p) =>
          p.purchase_number?.toLowerCase().includes(ql) ||
          p.supplier_name?.toLowerCase().includes(ql) ||
          p.supplier_invoice_no?.toLowerCase().includes(ql)
      )
      .slice(0, 8);
    setPurchaseSearchResults(results);
  };

  const selectPurchase = async (purchase: PurchaseDoc) => {
    setSelectedPurchase(purchase);
    setPurchaseSearchResults([]);
    setPurchaseSearchQuery(purchase.purchase_number);

    // A purchase's lines live in purchase_items; the document row only carries `lines` on records
    // migrated from the old store, so reading it alone showed every posted bill as empty.
    const loaded = await purchaseService.getPurchaseBillById(purchase.id);
    const rawLines: any[] = loaded && loaded.items.length > 0 ? loaded.items : purchase.lines || [];

    // Build return lines from purchase lines
    const lines: ReturnLineState[] = rawLines.map((item: any, i: number) => {
      const units = baseUnitsOf(item);
      return {
        product_id: item.product_id || `prod_${i}`,
        product_name: item.product_name || item.name || "Unknown",
        hsn_code: item.hsn_code,
        batch_id: item.batch_id || "",
        batch_no: item.batch_no || "",
        expiry_date: item.expiry_date,
        purchased_qty: units,
        purchase_rate: unitRateOf(item, units),
        gst_percent: item.gst_percent || item.gst || 12,
        reason: "expired" as PurchaseReturnReason,
        return_qty: 0,
        selected: false,
      };
    });
    setReturnLines(lines);
    setFormStep("line_selection");
  };

  // ── Line editing ──────────────────────────────────────────────────────────────
  const toggleLine = (idx: number) => {
    setReturnLines((prev) =>
      prev.map((l, i) => {
        if (i !== idx) return l;
        const newSelected = !l.selected;
        return { ...l, selected: newSelected, return_qty: newSelected ? 1 : 0 };
      })
    );
  };

  const updateLineField = <K extends keyof ReturnLineState>(idx: number, field: K, value: ReturnLineState[K]) => {
    setReturnLines((prev) =>
      prev.map((l, i) => {
        if (i !== idx) return l;
        if (field === "return_qty") {
          const qty = Math.max(0, Math.min(Number(value), l.purchased_qty));
          return { ...l, return_qty: qty, selected: qty > 0 };
        }
        return { ...l, [field]: value };
      })
    );
  };

  // ── Calculations ──────────────────────────────────────────────────────────────
  const selectedLines = returnLines.filter((l) => l.selected && l.return_qty > 0);

  const calcTotals = () => {
    let subtotal = 0;
    let taxTotal = 0;
    let grandTotal = 0;
    for (const l of selectedLines) {
      const taxable = l.purchase_rate * l.return_qty;
      const gstAmt = (taxable * l.gst_percent) / 100;
      subtotal += taxable;
      taxTotal += gstAmt;
      grandTotal += taxable + gstAmt;
    }
    // Sending the whole bill back gives back its round off too.
    const wholeBill =
      returnLines.length > 0 && returnLines.every((l) => l.selected && l.return_qty === l.purchased_qty);
    if (wholeBill) grandTotal += Number(selectedPurchase?.round_off || 0);
    return {
      subtotal: Math.round(subtotal * 100) / 100,
      taxTotal: Math.round(taxTotal * 100) / 100,
      grandTotal: Math.round(grandTotal * 100) / 100,
    };
  };

  const totals = calcTotals();

  const handlePrintDebitNote = (ret: any) => {
    const header = companySettingsService.getStorePrintHeader();
    const printData: DebitNotePrintData = {
      return_number: ret.return_number,
      return_date: ret.return_date,
      original_purchase_number: ret.original_purchase_number,
      supplier_invoice_no: ret.supplier_invoice_no,
      store_name: header.store_name,
      store_address: header.store_address,
      store_phone: header.store_phone,
      store_gstin: header.store_gstin,
      store_type: header.store_type,
      supplier_name: ret.supplier_name,
      supplier_gstin: ret.supplier_gstin,
      lines: (ret.lines || []).map((l: any) => ({
        description: l.product_name,
        hsn_code: l.hsn_code,
        batch_no: l.batch_no,
        expiry_date: l.expiry_date,
        qty: l.return_qty,
        rate: l.purchase_rate,
        gst_percent: l.gst_percent,
        amount: l.total_amount,
        reason: l.reason,
      })),
      subtotal: ret.subtotal,
      cgst_total: ret.cgst_total,
      sgst_total: ret.sgst_total,
      tax_total: ret.tax_total,
      round_off: ret.round_off,
      grand_total: ret.grand_total,
      settlement_type: ret.settlement_type,
      notes: ret.notes,
    };

    setPreviewModalState({
      isOpen: true,
      data: printData,
      title: `Debit Note Preview - #${ret.return_number}`,
    });
  };

  // ── Save ──────────────────────────────────────────────────────────────────────
  const handleSave = async () => {
    if (selectedLines.length === 0) {
      showToast("Select at least one item to return", "error");
      return;
    }
    if (!selectedPurchase) return;

    setSaving(true);
    try {
      const lines: PurchaseReturnLineInput[] = selectedLines.map((l) => ({
        product_id: l.product_id,
        product_name: l.product_name,
        hsn_code: l.hsn_code,
        batch_id: l.batch_id,
        batch_no: l.batch_no,
        expiry_date: l.expiry_date,
        purchased_qty: l.purchased_qty,
        return_qty: l.return_qty,
        purchase_rate: l.purchase_rate,
        gst_percent: l.gst_percent,
        reason: l.reason,
      }));

      const input: PurchaseReturnInput = {
        original_purchase_id: selectedPurchase.id,
        original_purchase_number: selectedPurchase.purchase_number,
        supplier_id: selectedPurchase.supplier_id || `sup_${Date.now()}`,
        supplier_name: selectedPurchase.supplier_name,
        supplier_gstin: selectedPurchase.supplier_gstin,
        supplier_invoice_no: selectedPurchase.supplier_invoice_no,
        lines,
        settlement_type: settlementType,
        refund_mode: settlementType === "refund" ? refundMode : undefined,
        notes,
      };

      const result = await purchaseReturnService.createPurchaseReturn(input);
      if (result.syncState === "synced") {
        showToast(`Debit Note ${result.returnNumber} posted — ₹${result.grandTotal.toFixed(2)} debit`, "success");
      } else if (result.syncMessage) {
        showToast(
          `Debit Note ${result.returnNumber} saved on this till; the server has not accepted it yet: ${result.syncMessage}`,
          "error"
        );
      } else {
        showToast(
          `Debit Note ${result.returnNumber} saved on this till — it will post when the server is reachable`
        );
      }
      setIsFormOpen(false);
      loadList();

      // Open Print Preview Modal
      try {
        const ret = await purchaseReturnService.getPurchaseReturnById(result.returnId);
        if (ret) {
          handlePrintDebitNote(ret);
        }
      } catch (_) {
        // print is non-fatal
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to create debit note", "error");
    } finally {
      setSaving(false);
    }
  };

  // ── Filtered list ─────────────────────────────────────────────────────────────
  const filteredReturns = returns.filter((r) => {
    const q = listSearch.toLowerCase();
    const matchesSearch =
      !q ||
      r.return_number.toLowerCase().includes(q) ||
      r.supplier_name?.toLowerCase().includes(q) ||
      r.original_purchase_number?.toLowerCase().includes(q);
    const matchesStatus = statusFilter === "all" || r.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  const statusBadge = (status: string) => {
    if (status === "completed")
      return <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-accent">Completed</span>;
    if (status === "cancelled")
      return <span className="rounded-full bg-danger-bg text-danger px-2.5 py-0.5 text-xs font-semibold">Cancelled</span>;
    return <span className="rounded-full bg-warn-bg px-2.5 py-0.5 text-xs font-semibold text-warn">Draft</span>;
  };

  // ─────────────────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4 font-sans">
      {/* Toast */}
      {toast && (
        <div
          className={`fixed bottom-32 right-4 z-[60] flex items-center gap-2 rounded px-4 py-3 text-xs font-semibold shadow-dialog transition-colors ${
            toast.type === "success"
              ? "bg-accent-soft text-accent border border-accent"
              : "bg-danger-bg text-danger border border-danger-line"
          }`}
        >
          {toast.type === "success" ? <CheckCircle className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
          <span>{toast.msg}</span>
        </div>
      )}

      {/* Header */}
      <div className="page-bar flex items-center justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-ink ">
            <ArrowUpFromLine className="h-5 w-5 text-accent" />
            Purchase Returns (Debit Notes)
          </h2>
          <p className="text-xs text-ink-2 mt-0.5">Return stock to supplier, issue debit notes, reverse input GST.</p>
        </div>
        <button
          onClick={openForm}
          className="flex items-center gap-2 rounded bg-accent px-4 py-2 text-xs font-semibold text-accent-ink shadow-xs hover:bg-accent-hover transition-colors"
        >
          <Plus className="h-4 w-4" />
          New Purchase Return
        </button>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-2" />
          <input
            type="text"
            value={listSearch}
            onChange={(e) => setListSearch(e.target.value)}
            placeholder="Search return no, purchase no, supplier..."
            className="w-full rounded border border-line bg-surface pl-8 pr-3 py-2 text-xs text-ink placeholder-ink-3/60 focus:border-accent focus:outline-none"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded border border-line bg-surface px-3 py-2 text-xs font-medium text-ink focus:border-accent focus:outline-none"
        >
          <option value="all">All Statuses</option>
          <option value="completed">Completed</option>
          <option value="cancelled">Cancelled</option>
          <option value="draft">Draft</option>
        </select>
      </div>

      {/* List */}
      <div className="rounded border border-line bg-surface shadow-xs overflow-hidden">
        {/* A register the store refused to answer says so, instead of showing an empty book. */}
        {listError && (
          <div className="flex items-center justify-between border-b border-danger-line bg-danger-bg px-4 py-2.5 text-xs text-danger">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-danger shrink-0" />
              <span>
                <strong>Could not read the debit note register from the store.</strong> {listError}. No notes are
                listed until the store answers.
              </span>
            </div>
            <button
              onClick={() => loadList()}
              className="text-xs font-semibold underline hover:no-underline ml-2 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}
        <div className="flex items-center justify-between border-b border-line px-4 py-3 bg-canvas">
          <h3 className="text-xs font-semibold text-ink-2">Debit Note Register</h3>
          <span className="text-xs text-ink-2 font-mono tabular-nums">{filteredReturns.length} Records</span>
        </div>
        <div className="overflow-x-auto">
          <table className="app-sheet w-full text-left text-xs">
            <thead className="border-b border-line bg-canvas text-xs font-semibold text-ink-2">
              <tr>
                <th className="px-4 py-3">Return No</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Purchase Bill</th>
                <th className="px-4 py-3">Supplier</th>
                <th className="px-4 py-3 text-right">Debit Amt</th>
                <th className="px-4 py-3">Settlement</th>
                <th className="px-4 py-3 text-center">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {listLoading ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-ink-2">
                    <RefreshCw className="mx-auto h-6 w-6 animate-spin text-accent mb-1" />
                    Loading...
                  </td>
                </tr>
              ) : filteredReturns.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-ink-2">
                    <ArrowUpFromLine className="mx-auto h-8 w-8 text-ink-3 mb-1" />
                    <p className="font-semibold text-ink">
                      {listError ? "The note register could not be read" : "No purchase returns yet"}
                    </p>
                    {listError ? (
                      <p className="text-xs text-danger">
                        The store could not be reached, so this register is empty. It is not showing notes from this
                        machine.
                      </p>
                    ) : (
                      <p className="text-xs text-ink-2">Click "New Purchase Return" to return stock to supplier</p>
                    )}
                  </td>
                </tr>
              ) : (
                filteredReturns.map((r) => (
                  <tr key={r.id} className="hover:bg-canvas transition-colors">
                    <td className="px-4 py-3 font-mono font-semibold text-accent tabular-nums">{r.return_number}</td>
                    <td className="px-4 py-3 text-ink-2 font-mono tabular-nums">{r.return_date}</td>
                    <td className="px-4 py-3 font-mono font-semibold text-accent tabular-nums">{r.original_purchase_number || "—"}</td>
                    <td className="px-4 py-3 font-semibold text-ink">{r.supplier_name}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-ink tabular-nums">
                      {formatINR(Number(r.grand_total || 0))}
                    </td>
                    <td className="px-4 py-3 text-ink-2">
                      <span className="rounded-full bg-canvas border border-line px-2.5 py-0.5 text-xs font-medium text-ink-2">
                        {r.settlement_type === "credit_adjust" ? "Credit Adjust" : `Refund (${r.refund_mode || ""})`}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-center">{statusBadge(r.status)}</td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        onClick={() => handlePrintDebitNote(r)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-warn hover:text-accent-ink bg-warn-bg hover:bg-warn border border-warn-line rounded-lg transition"
                        title="Print Debit Note"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>Print</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── New Purchase Return Modal ─────────────────────────────────────────── */}
      {isFormOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 font-sans">
          <div className="flex max-h-[92vh] w-full max-w-4xl flex-col rounded border border-line bg-surface shadow-dialog overflow-hidden">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-line bg-surface px-5 py-3">
              <div className="flex items-center gap-3">
                <ArrowUpFromLine className="h-5 w-5 text-accent" />
                <div>
                  <h3 className="text-sm font-semibold text-ink">New Purchase Return / Debit Note</h3>
                  <p className="text-xs text-ink-2">
                    {formStep === "purchase_search"
                      ? "Step 1: Select the original purchase bill"
                      : formStep === "line_selection"
                      ? "Step 2: Select items and quantities to return"
                      : "Step 3: Choose settlement method"}
                  </p>
                </div>
              </div>
              <button onClick={() => setIsFormOpen(false)} className="rounded p-1.5 text-ink-2 hover:bg-surface-hover hover:text-ink cursor-pointer">
                <XCircle className="h-5 w-5" />
              </button>
            </div>

            {/* Steps */}
            <div className="flex items-center gap-0 border-b border-line bg-canvas px-5 py-2">
              {["Purchase", "Items", "Settlement"].map((step, idx) => {
                const stepKeys = ["purchase_search", "line_selection", "settlement"];
                const isActive = stepKeys[idx] === formStep;
                const isPast = stepKeys.indexOf(formStep) > idx;
                return (
                  <React.Fragment key={step}>
                    <div
                      className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                        isActive
                          ? "bg-accent-soft text-accent border border-accent-soft"
                          : isPast
                          ? "bg-surface text-ink border border-line"
                          : "text-ink-2"
                      }`}
                    >
                      <span
                        className={`h-4 w-4 rounded-full text-center text-xs leading-4 font-semibold ${
                          isActive ? "bg-accent text-accent-ink" : isPast ? "bg-ink text-accent-ink" : "bg-line text-ink-2"
                        }`}
                      >
                        {idx + 1}
                      </span>
                      {step}
                    </div>
                    {idx < 2 && <ChevronDown className="h-3 w-3 -rotate-90 text-line mx-1" />}
                  </React.Fragment>
                );
              })}
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {/* Step 1 */}
              {formStep === "purchase_search" && (
                <div className="space-y-4">
                  <div className="relative">
                    <label className="mb-1 block text-xs font-semibold text-ink">
                      Search Purchase Bill by Bill No, Supplier Name, or Supplier Invoice No
                    </label>
                    <div className="relative">
                      <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-3" />
                      <input
                        ref={searchRef}
                        type="text"
                        value={purchaseSearchQuery}
                        onChange={(e) => handlePurchaseSearch(e.target.value)}
                        placeholder="e.g. PB-123456, Apex Pharma, SUP-INV-001..."
                        className="w-full rounded-lg border border-line bg-surface-subtle pl-9 pr-3 py-2.5 text-xs text-ink focus:border-warn-line focus:bg-surface focus:outline-none"
                      />
                    </div>
                    {purchaseSearchResults.length > 0 && (
                      <div className="absolute top-full left-0 right-0 z-10 mt-1 rounded-lg border border-line bg-surface shadow-lg overflow-hidden">
                        {purchaseSearchResults.map((p) => (
                          <button
                            key={p.id}
                            onClick={() => selectPurchase(p)}
                            className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs hover:bg-warn-bg"
                          >
                            <div>
                              <span className="font-mono font-semibold text-accent">{p.purchase_number}</span>
                              <span className="mx-2 text-ink-3">•</span>
                              <span className="font-medium text-ink">{p.supplier_name}</span>
                              {p.supplier_invoice_no && (
                                <span className="ml-2 text-ink-3">({p.supplier_invoice_no})</span>
                              )}
                            </div>
                            <div className="text-right">
                              {p.grand_total != null && (
                                <div className="font-mono font-semibold text-ink">{formatINR(Number(p.grand_total || 0))}</div>
                              )}
                              <div className="text-xs text-ink-3">{p.purchase_date}</div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="rounded-lg border border-dashed border-line bg-surface-subtle p-6 text-center text-xs text-ink-3">
                    <Truck className="mx-auto h-8 w-8 text-ink-3 mb-2" />
                    <p className="font-medium">Search for a purchase bill to load its items</p>
                    <p className="text-xs mt-0.5">Type at least 2 characters to search</p>
                  </div>
                </div>
              )}

              {/* Step 2 */}
              {formStep === "line_selection" && selectedPurchase && (
                <div className="space-y-4">
                  <div className="grid grid-cols-4 gap-3 rounded-lg border border-line bg-surface-subtle p-3 text-xs">
                    <div>
                      <p className="text-xs font-semibold uppercase text-ink-3">Purchase Bill</p>
                      <p className="font-mono font-semibold text-accent">{selectedPurchase.purchase_number}</p>
                    </div>
                    <div>
                      <p className="text-xs font-semibold uppercase text-ink-3">Date</p>
                      <p className="font-medium text-ink">{selectedPurchase.purchase_date}</p>
                    </div>
                    <div>
                      <p className="text-xs font-semibold uppercase text-ink-3">Supplier</p>
                      <p className="font-medium text-ink">{selectedPurchase.supplier_name}</p>
                    </div>
                    <div>
                      <p className="text-xs font-semibold uppercase text-ink-3">Supplier Inv #</p>
                      <p className="font-mono text-ink">{selectedPurchase.supplier_invoice_no || "—"}</p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-ink">Select items to return to supplier:</span>
                    <div className="flex gap-2">
                      <button
                        onClick={() =>
                          setReturnLines((prev) =>
                            prev.map((l) => ({ ...l, selected: true, return_qty: l.purchased_qty }))
                          )
                        }
                        className="text-xs font-semibold text-warn hover:underline"
                      >
                        Select All
                      </button>
                      <span className="text-ink-3">|</span>
                      <button
                        onClick={() => setReturnLines((prev) => prev.map((l) => ({ ...l, selected: false, return_qty: 0 })))}
                        className="text-xs font-semibold text-ink-3 hover:underline"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {returnLines.length === 0 ? (
                    <div className="py-8 text-center text-xs text-ink-3">
                      This purchase bill has no line items recorded.
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-lg border border-line">
                      <table className="app-sheet w-full text-xs">
                        <thead className="border-b border-line bg-canvas text-ink-2">
                          <tr>
                            <th className="px-3 py-2 w-6"></th>
                            <th className="px-3 py-2 text-left">Product</th>
                            <th className="px-3 py-2 text-center">Batch / Exp</th>
                            <th className="px-3 py-2 text-center">Purchased</th>
                            <th className="px-3 py-2 text-center">Return Qty</th>
                            <th className="px-3 py-2 text-right">Rate</th>
                            <th className="px-3 py-2 text-left">Reason</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line-soft">
                          {returnLines.map((line, idx) => (
                            <tr
                              key={idx}
                              className={`transition-colors ${
                                line.selected ? "bg-warn-bg" : "hover:bg-surface-subtle"
                              }`}
                            >
                              <td className="px-3 py-2 text-center">
                                <input
                                  type="checkbox"
                                  checked={line.selected}
                                  onChange={() => toggleLine(idx)}
                                  className="accent-orange-600"
                                />
                              </td>
                              <td className="px-3 py-2">
                                <div className="font-medium text-ink">{line.product_name}</div>
                              </td>
                              <td className="px-3 py-2 text-center font-mono text-ink">
                                <div>{line.batch_no || "—"}</div>
                                {line.expiry_date && (
                                  <div className="text-xs text-ink-3">Exp: {formatExpiryDisplay(line.expiry_date)}</div>
                                )}
                              </td>
                              <td className="px-3 py-2 text-center font-mono">{line.purchased_qty}</td>
                              <td className="px-3 py-2 text-center">
                                <input
                                  type="number"
                                  min={0}
                                  max={line.purchased_qty}
                                  value={line.return_qty}
                                  onChange={(e) => updateLineField(idx, "return_qty", Number(e.target.value) as any)}
                                  className="w-16 rounded border border-line px-2 py-1 text-center text-xs font-mono focus:border-warn-line focus:outline-none"
                                />
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-ink">
                                {formatINR(line.purchase_rate)}
                              </td>
                              <td className="px-3 py-2">
                                <select
                                  value={line.reason}
                                  disabled={!line.selected}
                                  onChange={(e) => updateLineField(idx, "reason", e.target.value as PurchaseReturnReason)}
                                  className="rounded border border-line px-2 py-1 text-xs text-ink focus:outline-none disabled:bg-canvas"
                                >
                                  {RETURN_REASONS.map((r) => (
                                    <option key={r.value} value={r.value}>
                                      {r.label}
                                    </option>
                                  ))}
                                </select>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {selectedLines.length > 0 && (
                    <div className="flex justify-end">
                      <div className="rounded-lg border border-warn-line bg-warn-bg p-3 text-xs min-w-[220px]">
                        <div className="flex justify-between text-ink-2">
                          <span>Taxable Amount:</span>
                          <span className="font-mono">{formatINR(totals.subtotal)}</span>
                        </div>
                        <div className="flex justify-between text-ink-2">
                          <span>GST Reversal:</span>
                          <span className="font-mono">{formatINR(totals.taxTotal)}</span>
                        </div>
                        <div className="mt-1 flex justify-between border-t border-warn-line pt-1 font-semibold text-warn">
                          <span>Debit Note Amount:</span>
                          <span className="font-mono">{formatINR(totals.grandTotal)}</span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Step 3 */}
              {formStep === "settlement" && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="rounded-lg border border-line bg-surface-subtle p-4 text-xs">
                      <h4 className="mb-2 font-semibold text-ink">Return Summary</h4>
                      <div className="space-y-1.5">
                        <div className="flex justify-between text-ink-2">
                          <span>Items Returning:</span>
                          <span className="font-semibold">{selectedLines.length}</span>
                        </div>
                        <div className="flex justify-between text-ink-2">
                          <span>Supplier:</span>
                          <span className="font-semibold text-ink">{selectedPurchase?.supplier_name}</span>
                        </div>
                        <div className="flex justify-between border-t border-line pt-1.5 text-warn font-semibold">
                          <span>Debit Note Amount:</span>
                          <span className="font-mono">{formatINR(totals.grandTotal)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-3">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-ink">Settlement Method</label>
                        <div className="space-y-1.5">
                          {[
                            { value: "credit_adjust" as const, label: "Adjust Against Payable", desc: "Reduce supplier outstanding" },
                            { value: "refund" as const, label: "Refund from Supplier", desc: "Receive cash / bank transfer" },
                          ].map((opt) => (
                            <button
                              key={opt.value}
                              onClick={() => setSettlementType(opt.value)}
                              className={`flex w-full items-start gap-2 rounded-lg border px-3 py-2 text-left text-xs font-semibold transition-colors ${
                                settlementType === opt.value
                                  ? "border-warn bg-warn-bg text-warn"
                                  : "border-line bg-surface text-ink hover:border-line"
                              }`}
                            >
                              <div
                                className={`mt-0.5 h-3 w-3 flex-shrink-0 rounded-full border-2 ${
                                  settlementType === opt.value ? "border-warn bg-warn" : "border-line"
                                }`}
                              />
                              <div>
                                <div>{opt.label}</div>
                                <div className="text-xs font-normal text-ink-3">{opt.desc}</div>
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>

                      {settlementType === "refund" && (
                        <div>
                          <label className="mb-1 block text-xs font-semibold text-ink">Refund Method</label>
                          <select
                            value={refundMode}
                            onChange={(e) => setRefundMode(e.target.value as any)}
                            className="w-full rounded-lg border border-line px-3 py-2 text-xs focus:border-warn-line focus:outline-none"
                          >
                            <option value="Cash">Cash</option>
                            <option value="Bank Transfer">Bank Transfer</option>
                            <option value="UPI">UPI</option>
                          </select>
                        </div>
                      )}

                      <div>
                        <label className="mb-1 block text-xs font-semibold text-ink">Notes (optional)</label>
                        <textarea
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                          rows={2}
                          placeholder="Return reason summary, batch details, manager approval..."
                          className="w-full rounded-lg border border-line px-3 py-2 text-xs placeholder-ink-3 focus:border-warn-line focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between border-t border-line bg-surface-subtle px-5 py-3">
              <button
                onClick={() => {
                  if (formStep === "purchase_search") setIsFormOpen(false);
                  else if (formStep === "line_selection") setFormStep("purchase_search");
                  else if (formStep === "settlement") setFormStep("line_selection");
                }}
                className="rounded-lg border border-line bg-surface px-4 py-2 text-xs font-semibold text-ink hover:bg-canvas"
              >
                {formStep === "purchase_search" ? "Cancel" : "Back"}
              </button>

              <div className="flex items-center gap-2">
                {formStep === "line_selection" ? (
                  <button data-enter-primary
                    onClick={() => {
                      if (selectedLines.length === 0) {
                        showToast("Select at least one item to return", "error");
                        return;
                      }
                      setFormStep("settlement");
                    }}
                    className="flex items-center gap-2 rounded-lg bg-surface px-5 py-2 text-xs font-semibold text-ink hover:bg-surface-hover border border-line"
                  >
                    Next: Settlement →
                  </button>
                ) : formStep === "settlement" ? (
                  <button data-enter-primary
                    onClick={handleSave}
                    disabled={saving}
                    className="flex items-center gap-2 rounded-lg bg-surface px-5 py-2 text-xs font-semibold text-ink hover:bg-surface-hover disabled:opacity-60 border border-line"
                  >
                    {saving ? (
                      <>
                        <RefreshCw className="h-4 w-4 animate-spin" />
                        Saving...
                      </>
                    ) : (
                      <>
                        <Printer className="h-4 w-4" />
                        Save & Print Debit Note
                      </>
                    )}
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Print Preview Modal */}
      {previewModalState.isOpen && previewModalState.data && (
        <PrintPreviewModal
          isOpen={previewModalState.isOpen}
          onClose={() => setPreviewModalState({ isOpen: false, data: null })}
          docType="debit_note"
          title={previewModalState.title || "Debit Note Preview"}
          data={previewModalState.data}
          initialFormat="a4"
        />
      )}
    </div>
  );
};
