import { storeToday } from "../lib/dateTimeUtils";
import React, { useState, useEffect, useRef } from "react";
import { formatINR } from "../components/ui/format";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  customerDebitNoteService,
  type CustomerDebitNoteRecord,
  type DebitNoteLine,
  type InvoiceAllocation,
  type DebitNoteStatus,
  type CreditNoteOption,
  type ReturnCondition,
  type ReturnReason,
  type VarianceAction,
  type LineStatus,
  type CreditNoteRecord,
  checkSec34TimeLimit,
  formatPackQty,
} from "../lib/billing/customerDebitNoteService";
import { partiesStore, type Customer } from "../lib/masters/partiesStore";
import { productsStore, type ProductItem } from "../lib/masters/productsStore";
import { printingEngine, type CreditNotePrintData } from "../lib/printing/printingEngine";
import { companySettingsService } from "../lib/settings/companySettingsService";
import { invoiceManagementService, type InvoiceRecord, type InvoiceItemRecord } from "../lib/billing/invoiceManagementService";
import { PrintPreviewModal } from "../components/PrintPreviewModal";
import { useModalEscape } from "../lib/ui/modalEscapeManager";
import {
  Undo2,
  Search,
  Plus,
  XCircle,
  CheckCircle,
  AlertCircle,
  Receipt,
  Printer,
  FileSpreadsheet,
  Building2,
  Split,
  Layers,
  ShieldCheck,
  Sparkles,
  Eye,
  Check,
  X,
  ChevronRight,
  AlertTriangle,
  RotateCcw,
  ExternalLink,
} from "lucide-react";

export const CustomerDebitNotePage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  // --- List State ---
  const [debitNotes, setDebitNotes] = useState<CustomerDebitNoteRecord[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listSearch, setListSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [varianceOnly, setVarianceOnly] = useState(false);
  const [toast, setToast] = useState<{ msg: string; type: "success" | "error" } | null>(null);

  // --- Modal & Form State ---
  const [isFormOpen, setIsFormOpen] = useState(false);
  useModalEscape(isFormOpen, () => setIsFormOpen(false));
  const [selectedDn, setSelectedDn] = useState<CustomerDebitNoteRecord | null>(null);
  const [activeLineIndex, setActiveLineIndex] = useState(0);

  // Form Fields
  const [debitNoteNumber, setDebitNoteNumber] = useState("");
  const [debitNoteDate, setDebitNoteDate] = useState(storeToday());
  const [receivedDate, setReceivedDate] = useState(storeToday());
  const [customerId, setCustomerId] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const [customersList, setCustomersList] = useState<Customer[]>([]);
  const [customerDnAmount, setCustomerDnAmount] = useState("");
  const [creditNoteOption, setCreditNoteOption] = useState<CreditNoteOption>("B");
  const [notes, setNotes] = useState("");
  const [attachmentName, setAttachmentName] = useState("");

  // Product Lines in Form
  const [formLines, setFormLines] = useState<
    Array<{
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
      variance_action?: VarianceAction;
      variance_reason?: string;
      line_status: LineStatus;
    }>
  >([]);

  // Product Search for Adding Lines
  const [allProducts, setAllProducts] = useState<ProductItem[]>([]);
  const [productQuery, setProductQuery] = useState("");
  const [saving, setSaving] = useState(false);

  // Sub-Modals
  const [isApprovalModalOpen, setIsApprovalModalOpen] = useState(false);
  useModalEscape(isApprovalModalOpen, () => setIsApprovalModalOpen(false));
  const [isIssueModalOpen, setIsIssueModalOpen] = useState(false);
  useModalEscape(isIssueModalOpen, () => setIsIssueModalOpen(false));
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);
  useModalEscape(isReportModalOpen, () => setIsReportModalOpen(false));
  const [reportData, setReportData] = useState<any>(null);

  // Matched Invoice Inspection Drawer State
  const [inspectedInvoice, setInspectedInvoice] = useState<{
    invoice: InvoiceRecord;
    items: InvoiceItemRecord[];
  } | null>(null);
  useModalEscape(Boolean(inspectedInvoice), () => setInspectedInvoice(null));

  // Print Preview Modal State
  const [previewModalState, setPreviewModalState] = useState<{
    isOpen: boolean;
    data: CreditNotePrintData | null;
    title?: string;
  }>({
    isOpen: false,
    data: null,
  });

  const handleInspectMatchedInvoice = async (invoiceId: string) => {
    try {
      const details = await invoiceManagementService.getInvoiceWithDetails(invoiceId);
      if (details) {
        setInspectedInvoice(details);
      } else {
        showToast("Invoice details not found", "error");
      }
    } catch (err: any) {
      showToast(err.message || "Failed to load invoice details", "error");
    }
  };

  const showToast = (msg: string, type: "success" | "error" = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 6000);
  };

  const loadData = async () => {
    setListLoading(true);
    try {
      const [dns, custs, prods] = await Promise.all([
        customerDebitNoteService.getDebitNotes({
          searchQuery: listSearch,
          status: statusFilter,
          varianceOnly,
        }),
        partiesStore.getAllCustomers(),
        productsStore.getAllProducts(),
      ]);
      setDebitNotes(dns);
      setCustomersList(custs);
      setAllProducts(prods);
    } catch (err: any) {
      showToast(err.message || "Failed to load debit notes", "error");
    } finally {
      setListLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [listSearch, statusFilter, varianceOnly]);

  const openNewForm = () => {
    setSelectedDn(null);
    setDebitNoteNumber("");
    setDebitNoteDate(storeToday());
    setReceivedDate(storeToday());
    setCustomerId("");
    setCustomerSearch("");
    setCustomerDnAmount("");
    setCreditNoteOption("B");
    setNotes("");
    setAttachmentName("");
    setFormLines([]);
    setActiveLineIndex(0);
    setIsFormOpen(true);
  };

  const openDetail = (dn: CustomerDebitNoteRecord) => {
    setSelectedDn(dn);
    setDebitNoteNumber(dn.debit_note_number);
    setDebitNoteDate(dn.debit_note_date);
    setReceivedDate(dn.received_date);
    setCustomerId(dn.customer_id);
    setCustomerSearch(dn.customer_name);
    setCustomerDnAmount(String(dn.customer_dn_amount));
    setCreditNoteOption(dn.credit_note_option);
    setNotes(dn.notes || "");
    setAttachmentName(dn.attachment_name || "");
    setFormLines(
      dn.lines.map((l) => ({
        product_id: l.product_id,
        product_name: l.product_name,
        hsn_code: l.hsn_code,
        batch_no: l.batch_no,
        expiry_date: l.expiry_date,
        customer_qty: l.customer_qty,
        customer_loose_qty: l.customer_loose_qty || 0,
        units_per_pack: l.units_per_pack || l.allocations?.[0]?.units_per_pack || 1,
        customer_unit_price: l.customer_unit_price,
        customer_gst_percent: l.customer_gst_percent,
        customer_line_total: l.customer_line_total,
        allocations: l.allocations || [],
        variance_action: l.variance_action,
        variance_reason: l.variance_reason,
        line_status: l.line_status || "pending",
      }))
    );
    setActiveLineIndex(0);
    setIsFormOpen(true);
  };

  const handleAddProductLine = (prod: ProductItem) => {
    const defaultUnitPrice = prod.sel_rate || 0;
    const gst = prod.gst_percent || 12;
    const defaultQty = 1;
    const taxable = defaultQty * defaultUnitPrice;
    // A store that prices with GST included has it inside the rate already.
    const inclusive = companySettingsService.getSettings().tax_mode === "inclusive";
    const total = inclusive ? taxable : taxable + (taxable * gst) / 100;

    const newLine = {
      product_id: prod.id,
      product_name: prod.name,
      hsn_code: prod.hsn_sac_code || "",
      customer_qty: defaultQty,
      customer_loose_qty: 0,
      units_per_pack: prod.units_per_pack || 1,
      customer_unit_price: defaultUnitPrice,
      customer_gst_percent: gst,
      customer_line_total: Math.round(total * 100) / 100,
      allocations: [],
      line_status: "pending" as LineStatus,
    };

    setFormLines((prev) => [...prev, newLine]);
    setActiveLineIndex(formLines.length);
    setProductQuery("");

    if (customerId) {
      triggerAutoSuggest(formLines.length, prod.id, undefined, defaultQty);
    }
  };

  const triggerAutoSuggest = async (lineIdx: number, prodId: string, batch?: string, qty?: number, loose?: number) => {
    if (!customerId) {
      showToast("Please select a customer first to auto-match invoices", "error");
      return;
    }
    const targetQty = qty !== undefined ? qty : formLines[lineIdx]?.customer_qty || 0;
    const targetLoose = loose ?? formLines[lineIdx]?.customer_loose_qty ?? 0;
    try {
      const suggestions = await customerDebitNoteService.autoSuggestAllocationsForLine(
        customerId,
        prodId,
        batch,
        targetQty,
        targetLoose
      );

      setFormLines((prev) => {
        const updated = [...prev];
        if (updated[lineIdx]) {
          updated[lineIdx] = {
            ...updated[lineIdx],
            allocations: suggestions,
          };
        }
        return updated;
      });

      if (suggestions.length > 0) {
        showToast(`Auto-matched ${suggestions.length} invoice(s) for ${suggestions[0].product_name}`, "success");
      } else {
        showToast("No matching sales invoices found with returnable stock", "error");
      }
    } catch (err: any) {
      showToast(err.message || "Failed to auto-suggest allocations", "error");
    }
  };

  const setCustomerQty = (idx: number, qty: number, loose: number) => {
    setFormLines((prev) =>
      prev.map((line, i) => {
        if (i !== idx) return line;
        const taxable = (qty + loose / Math.max(1, line.units_per_pack || 1)) * line.customer_unit_price;
        const tax =
          companySettingsService.getSettings().tax_mode === "inclusive" ? 0 : (taxable * line.customer_gst_percent) / 100;
        return {
          ...line,
          customer_qty: qty,
          customer_loose_qty: loose,
          customer_line_total: Math.round((taxable + tax) * 100) / 100,
        };
      })
    );
  };

  const setAllocationQty = (aIdx: number, qty: number, loose: number) => {
    setFormLines((prev) =>
      prev.map((line, i) =>
        i !== activeLineIndex
          ? line
          : {
              ...line,
              allocations: line.allocations.map((a, j) =>
                j === aIdx ? customerDebitNoteService.repriceAllocation(a, qty, loose) : a
              ),
            }
      )
    );
  };

  const handleSaveDebitNote = async () => {
    if (!debitNoteNumber.trim()) {
      showToast("Please enter Customer Debit Note Number", "error");
      return;
    }
    if (!customerId) {
      showToast("Please select a Customer", "error");
      return;
    }
    if (formLines.length === 0) {
      showToast("Please add at least one product line", "error");
      return;
    }

    const empty = formLines.find((l) => !l.customer_qty && !l.customer_loose_qty);
    if (empty) {
      showToast(`Enter a quantity for ${empty.product_name}`, "error");
      return;
    }

    setSaving(true);
    try {
      const parsedDnAmount = parseFloat(customerDnAmount) || 0;
      if (selectedDn) {
        await customerDebitNoteService.updateDebitNote(selectedDn.id, {
          customer_dn_amount: parsedDnAmount,
          credit_note_option: creditNoteOption,
          notes,
          attachment_name: attachmentName,
          lines: formLines,
        });
        showToast("Customer Debit Note updated successfully", "success");
      } else {
        const res = await customerDebitNoteService.createDebitNote({
          debit_note_number: debitNoteNumber,
          debit_note_date: debitNoteDate,
          received_date: receivedDate,
          customer_id: customerId,
          customer_dn_amount: parsedDnAmount,
          credit_note_option: creditNoteOption,
          notes,
          attachment_name: attachmentName,
          lines: formLines,
        });
        showToast(`Debit Note #${res.debitNoteNumber} registered successfully`, "success");
      }
      setIsFormOpen(false);
      loadData();
    } catch (err: any) {
      showToast(err.message || "Failed to save debit note", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleIssueCreditNotes = async () => {
    if (!selectedDn) return;
    try {
      const res = await customerDebitNoteService.issueCreditNotes(selectedDn.id, {
        creditNoteOption,
        creditNoteDate: storeToday(),
      });

      showToast(
        `Generated ${res.creditNotes.length} Credit Note(s): ${res.creditNotes.map((c) => c.credit_note_number).join(", ")} for ₹${res.totalCreditAmount.toFixed(2)}`,
        "success"
      );

      setIsIssueModalOpen(false);
      setIsFormOpen(false);
      loadData();

      if (res.creditNotes.length > 0) {
        handlePrintCreditNote(res.creditNotes[0]);
      }
    } catch (err: any) {
      showToast(err.message || "Failed to issue Credit Notes", "error");
    }
  };

  const handlePrintCreditNote = (cn: CreditNoteRecord) => {
    const header = companySettingsService.getStorePrintHeader();
    const printData: CreditNotePrintData = {
      return_number: cn.credit_note_number,
      return_date: cn.credit_note_date,
      original_invoice_number: cn.original_invoice_numbers.join(", "),
      customer_debit_note_number: cn.source_debit_note_number,
      invoice_references: cn.invoice_references,
      store_name: header.store_name,
      store_address: header.store_address,
      store_phone: header.store_phone,
      store_gstin: header.store_gstin,
      store_type: header.store_type,
      customer_name: cn.customer_name,
      customer_phone: cn.customer_phone,
      customer_gstin: cn.customer_gstin,
      lines: cn.lines.map((l) => ({
        description: l.product_name,
        hsn_code: l.hsn_code,
        batch_no: l.batch_no,
        expiry_date: l.expiry_date,
        qty: l.return_qty,
        loose_qty: l.loose_qty,
        rate: l.unit_price,
        gst_percent: l.gst_percent,
        amount: l.total_amount,
        reason: l.reason,
      })),
      // A tax-inclusive note stores the gross as its subtotal; the paper prints the value before tax.
      subtotal: Math.round((cn.grand_total - cn.tax_total - (cn.round_off || 0)) * 100) / 100,
      tax_total: cn.tax_total,
      cgst_total: cn.cgst_total,
      sgst_total: cn.sgst_total,
      round_off: cn.round_off,
      grand_total: cn.grand_total,
      refund_mode: cn.refund_mode,
      notes: cn.notes,
    };

    setPreviewModalState({
      isOpen: true,
      data: printData,
      title: `Credit Note Preview - #${cn.credit_note_number}`,
    });
  };

  const statusBadge = (status: DebitNoteStatus) => {
    switch (status) {
      case "approved":
      case "credit_note_issued":
      case "settled":
        return <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-accent">{status.replace("_", " ")}</span>;
      case "partially_approved":
        return <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-accent">Partially Approved</span>;
      case "disputed":
        return <span className="rounded-full bg-warn-bg px-2.5 py-0.5 text-xs font-semibold text-warn">Disputed</span>;
      case "rejected":
      case "cancelled":
        return <span className="rounded-full bg-danger-bg text-danger px-2.5 py-0.5 text-xs font-semibold">{status}</span>;
      default:
        return <span className="rounded-full bg-warn-bg px-2.5 py-0.5 text-xs font-semibold text-warn">{status.replace("_", " ")}</span>;
    }
  };

  // Form Calculations
  const totalCustomerAmount = parseFloat(customerDnAmount) || 0;
  const ourCalculatedTotal = formLines.reduce((acc, line) => {
    const lineTotal = line.allocations.reduce((sum, a) => sum + a.total_amount, 0);
    return acc + lineTotal;
  }, 0);
  const totalVariance = Math.round((totalCustomerAmount - ourCalculatedTotal) * 100) / 100;
  const activeLine = formLines[activeLineIndex];

  return (
    <div className="space-y-4 font-sans">
      {/* Toast Notification */}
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

      {/* Page Header */}
      <div className="page-bar flex items-center justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-ink ">
            <Building2 className="h-5 w-5 text-accent" />
            Customer Debit Notes (B2B Multi-Invoice Returns)
          </h2>
          <p className="text-xs text-ink-2 mt-0.5">
            Reconcile debit notes received from customers, auto-match invoices across batches, and issue GST Credit Notes (Sec 34).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={async () => {
              const rep = await customerDebitNoteService.getDebitNotesReport();
              setReportData(rep);
              setIsReportModalOpen(true);
            }}
            className="flex items-center gap-1.5 rounded border border-line bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-canvas shadow-xs transition-colors"
          >
            <FileSpreadsheet className="h-4 w-4 text-accent" />
            Debit Notes Report
          </button>
          <button
            onClick={openNewForm}
            className="flex items-center gap-2 rounded bg-accent px-4 py-2 text-xs font-semibold text-accent-ink shadow-xs hover:bg-accent-hover transition-colors"
          >
            <Plus className="h-4 w-4" />
            New Customer Debit Note
          </button>
        </div>
      </div>

      {/* Module Switcher Tabs */}
      <div className="flex items-center gap-2 border-b border-line">
        <button
          onClick={() => navigate("/returns/sales")}
          className="flex items-center gap-2 border-b-2 border-transparent pb-2 px-3 text-xs font-semibold text-ink-2 hover:text-ink transition-colors"
        >
          <Undo2 className="h-4 w-4" />
          Counter Returns (Walk-in)
        </button>
        <button
          className="flex items-center gap-2 border-b-2 border-accent pb-2 px-3 text-xs font-semibold text-accent"
        >
          <Building2 className="h-4 w-4" />
          Customer Debit Notes (B2B Multi-Invoice)
        </button>
      </div>

      {/* Filters Bar */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-2" />
          <input
            type="text"
            value={listSearch}
            onChange={(e) => setListSearch(e.target.value)}
            placeholder="Search DN no, customer, GSTIN, phone..."
            className="w-full rounded border border-line bg-surface pl-8 pr-3 py-2 text-xs text-ink placeholder-ink-3/60 focus:border-accent focus:outline-none"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded border border-line bg-surface px-3 py-2 text-xs font-medium text-ink focus:border-accent focus:outline-none"
        >
          <option value="all">All Statuses</option>
          <option value="received">Received</option>
          <option value="under_verification">Under Verification</option>
          <option value="approved">Approved</option>
          <option value="partially_approved">Partially Approved</option>
          <option value="disputed">Disputed</option>
          <option value="credit_note_issued">Credit Note Issued</option>
          <option value="settled">Settled</option>
          <option value="cancelled">Cancelled</option>
        </select>

        <label className="flex items-center gap-1.5 text-xs text-ink cursor-pointer select-none rounded border border-line bg-surface px-3 py-2 font-medium">
          <input
            type="checkbox"
            checked={varianceOnly}
            onChange={(e) => setVarianceOnly(e.target.checked)}
            className="rounded text-accent focus:ring-accent"
          />
          <span>Variance Only</span>
        </label>
      </div>

      {/* Debit Notes Table Card */}
      <div className="rounded border border-line bg-surface shadow-xs overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-4 py-3 bg-canvas">
          <h3 className="text-xs font-semibold text-ink-2">Customer Debit Note Register</h3>
          <span className="text-xs text-ink-2 font-mono tabular-nums">{debitNotes.length} Records</span>
        </div>
        <div className="overflow-x-auto">
          <table className="app-sheet w-full text-left text-xs">
            <thead className="border-b border-line bg-canvas text-xs font-semibold text-ink-2">
              <tr>
                <th className="px-4 py-3">Debit Note No</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3 text-right">Customer Stated</th>
                <th className="px-4 py-3 text-right">Our Calc</th>
                <th className="px-4 py-3 text-right">Variance</th>
                <th className="px-4 py-3 text-center">Strategy</th>
                <th className="px-4 py-3 text-center">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {listLoading ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-ink-2">
                    Loading customer debit notes...
                  </td>
                </tr>
              ) : debitNotes.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-ink-2">
                    No customer debit notes found. Click "New Customer Debit Note" to create one.
                  </td>
                </tr>
              ) : (
                debitNotes.map((dn) => {
                  const hasVariance = Math.abs(dn.variance) > 0.01;
                  return (
                    <tr key={dn.id} className="hover:bg-canvas transition-colors">
                      <td className="px-4 py-3 font-mono font-semibold text-accent tabular-nums">
                        #{dn.debit_note_number}
                      </td>
                      <td className="px-4 py-3 text-ink-2 font-mono tabular-nums">{dn.debit_note_date}</td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-ink">{dn.customer_name}</div>
                        {dn.customer_gstin && (
                          <div className="text-xs text-ink-2 font-mono">GSTIN: {dn.customer_gstin}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-medium text-ink tabular-nums">
                        {formatINR(dn.customer_dn_amount)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-accent tabular-nums">
                        {formatINR(dn.our_calculated_amount)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span
                          className={`font-mono font-semibold px-2 py-0.5 rounded-full text-xs tabular-nums ${
                            hasVariance
                              ? dn.variance > 0
                                ? "bg-danger-bg text-danger"
                                : "bg-warn-bg text-warn"
                              : "bg-accent-soft text-accent"
                          }`}
                        >
                          {dn.variance > 0 ? "+" : ""}{formatINR(dn.variance)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className="rounded-full bg-canvas border border-line px-2.5 py-0.5 text-xs font-medium text-ink-2">
                          Option {dn.credit_note_option}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-center">{statusBadge(dn.status)}</td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          onClick={() => openDetail(dn)}
                          className="rounded bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent hover:bg-accent-soft border border-accent transition-colors"
                        >
                          View / Reconcile
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── New / Reconcile Form Modal ────────────────────────────────────────── */}
      {isFormOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
          <div className="flex max-h-[92vh] w-full max-w-5xl flex-col rounded border border-line bg-surface shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-line bg-canvas px-5 py-3">
              <div className="flex items-center gap-3">
                <Building2 className="h-5 w-5 text-accent" />
                <div>
                  <h3 className="text-sm font-semibold text-ink">
                    {selectedDn ? `Customer Debit Note #${selectedDn.debit_note_number}` : "New Customer Debit Note"}
                  </h3>
                  <p className="text-xs text-ink-2">
                    Reconcile products against past invoices with batch-level FIFO matching.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsFormOpen(false)}
                className="rounded p-1.5 text-ink-2 hover:text-ink transition-colors"
              >
                <XCircle className="h-5 w-5" />
              </button>
            </div>

            {/* Modal Form Top Fields */}
            <div className="grid grid-cols-1 md:grid-cols-5 gap-3 border-b border-line bg-surface-subtle p-4 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-ink">Customer *</label>
                <select
                  value={customerId}
                  onChange={(e) => {
                    setCustomerId(e.target.value);
                    const c = customersList.find((cust) => cust.id === e.target.value);
                    if (c) setCustomerSearch(c.name);
                  }}
                  className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                >
                  <option value="">-- Select Customer --</option>
                  {customersList.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.gstin ? `(${c.gstin})` : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block font-semibold text-ink">Customer DN No. *</label>
                <input
                  type="text"
                  placeholder="e.g. DN-2026-99"
                  value={debitNoteNumber}
                  onChange={(e) => setDebitNoteNumber(e.target.value)}
                  className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 font-semibold text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block font-semibold text-ink">Customer DN Date</label>
                <input
                  type="date"
                  value={debitNoteDate}
                  onChange={(e) => setDebitNoteDate(e.target.value)}
                  className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block font-semibold text-ink">Customer Stated Amount (₹)</label>
                <input
                  type="number"
                  placeholder="0.00"
                  value={customerDnAmount}
                  onChange={(e) => setCustomerDnAmount(e.target.value)}
                  className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block font-semibold text-ink">Credit Note Strategy</label>
                <div className="flex items-center gap-1 mt-0.5">
                  <button
                    type="button"
                    onClick={() => setCreditNoteOption("B")}
                    className={`flex-1 rounded py-1 text-xs font-semibold border transition-colors ${
                      creditNoteOption === "B"
                        ? "bg-accent text-accent-ink border-accent"
                        : "bg-surface text-ink border-line hover:bg-canvas"
                    }`}
                  >
                    Opt B (Per Inv)
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreditNoteOption("A")}
                    className={`flex-1 rounded py-1 text-xs font-semibold border transition-colors ${
                      creditNoteOption === "A"
                        ? "bg-accent text-accent-ink border-accent"
                        : "bg-surface text-ink border-line hover:bg-canvas"
                    }`}
                  >
                    Opt A (Consol)
                  </button>
                </div>
              </div>
            </div>

            {/* Modal Body: Two-Pane Reconciler */}
            <div className="flex-1 flex overflow-hidden min-h-[380px]">
              {/* Left Pane: Customer Note Items */}
              <div className="w-[45%] border-r border-line flex flex-col bg-surface overflow-hidden">
                <div className="p-2.5 bg-canvas border-b border-line flex items-center justify-between text-xs">
                  <span className="font-semibold text-ink">
                    Debit Note Items ({formLines.length})
                  </span>

                  {/* Product Search Picker */}
                  <div className="relative w-48">
                    <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 text-ink-2" />
                    <input
                      type="text"
                      placeholder="Add product line..."
                      value={productQuery}
                      onChange={(e) => setProductQuery(e.target.value)}
                      className="w-full pl-6 pr-2 py-1 border border-line rounded-input text-xs bg-surface text-ink focus:outline-none focus:border-accent"
                    />
                    {productQuery.trim() && (
                      <div className="absolute left-0 right-0 top-full mt-1 bg-surface border border-line rounded shadow-xl max-h-48 overflow-y-auto z-30 divide-y divide-line/50">
                        {allProducts
                          .filter((p) => p.name.toLowerCase().includes(productQuery.toLowerCase()))
                          .slice(0, 6)
                          .map((prod) => (
                            <div
                              key={prod.id}
                              onClick={() => handleAddProductLine(prod)}
                              className="p-2 hover:bg-canvas cursor-pointer text-xs"
                            >
                              <div className="font-semibold text-ink">{prod.name}</div>
                              <div className="text-xs text-ink-2 font-mono tabular-nums">
                                Rate: ₹{prod.sel_rate || 0} | GST: {prod.gst_percent || 12}%
                              </div>
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-line-soft p-2 space-y-1.5">
                  {formLines.length === 0 ? (
                    <div className="py-12 text-center text-xs text-ink-3">
                      No product lines added yet. Use the search box above to add items from the customer's note.
                    </div>
                  ) : (
                    formLines.map((line, idx) => {
                      const isActive = activeLineIndex === idx;
                      const packSize = Math.max(1, line.units_per_pack || 1);
                      const allocatedQty = line.allocations.reduce((s, a) => s + a.return_qty, 0);
                      const allocatedLoose = line.allocations.reduce((s, a) => s + (a.return_loose_qty || 0), 0);
                      const allocatedUnits = line.allocations.reduce(
                        (s, a) => s + a.return_qty * (a.units_per_pack || packSize) + (a.return_loose_qty || 0),
                        0
                      );
                      const lineOurTotal = line.allocations.reduce((s, a) => s + a.total_amount, 0);
                      const varAmt = Math.round((line.customer_line_total - lineOurTotal) * 100) / 100;

                      return (
                        <div
                          key={idx}
                          onClick={() => setActiveLineIndex(idx)}
                          className={`p-2.5 rounded cursor-pointer border transition-colors ${
                            isActive
                              ? "bg-accent-soft/70 border-accent shadow-xs"
                              : "hover:bg-canvas border-line"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2 text-xs">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-semibold text-ink truncate">{line.product_name}</span>
                                {allocatedUnits === line.customer_qty * packSize + (line.customer_loose_qty || 0) ? (
                                  <span className="px-1.5 py-0.2 rounded-full text-xs font-semibold bg-accent-soft text-accent">
                                    Full ({formatPackQty(allocatedQty, allocatedLoose)})
                                  </span>
                                ) : allocatedUnits === 0 ? (
                                  <span className="px-1.5 py-0.2 rounded-full text-xs font-semibold bg-canvas text-ink-2">
                                    Unmatched
                                  </span>
                                ) : (
                                  <span className="px-1.5 py-0.2 rounded-full text-xs font-semibold bg-warn-bg text-warn">
                                    Part ({formatPackQty(allocatedQty, allocatedLoose)} of {formatPackQty(line.customer_qty, line.customer_loose_qty)})
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-3 text-xs text-ink-2 mt-1 font-mono tabular-nums">
                                <span>
                                  Qty:{" "}
                                  <input
                                    type="number"
                                    min={0}
                                    aria-label="Quantity on the debit note"
                                    value={line.customer_qty}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) =>
                                      setCustomerQty(idx, Math.max(0, parseInt(e.target.value) || 0), line.customer_loose_qty || 0)
                                    }
                                    className="w-12 px-1 py-0.2 border border-line rounded font-semibold text-center bg-surface text-ink"
                                  />
                                  {packSize > 1 && (
                                    <>
                                      {" "}Loose:{" "}
                                      <input
                                        type="number"
                                        min={0}
                                        aria-label="Loose quantity on the debit note"
                                        value={line.customer_loose_qty || 0}
                                        onClick={(e) => e.stopPropagation()}
                                        onChange={(e) =>
                                          setCustomerQty(idx, line.customer_qty, Math.max(0, parseInt(e.target.value) || 0))
                                        }
                                        className="w-12 px-1 py-0.2 border border-line rounded font-semibold text-center bg-surface text-ink"
                                      />
                                    </>
                                  )}
                                </span>
                                <span>Rate: ₹{line.customer_unit_price}</span>
                                <span>GST: {line.customer_gst_percent}%</span>
                              </div>
                            </div>

                            <div className="text-right shrink-0 font-mono tabular-nums">
                              <div className="text-ink-2">DN: {formatINR(line.customer_line_total)}</div>
                              <div className="font-semibold text-accent">Our: {formatINR(lineOurTotal)}</div>
                              {Math.abs(varAmt) > 0.01 && (
                                <div className={`text-xs font-semibold ${varAmt > 0 ? "text-danger" : "text-warn"}`}>
                                  {varAmt > 0 ? "+" : ""}{formatINR(varAmt)}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="mt-2 flex items-center justify-between pt-1 border-t border-line-soft">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                triggerAutoSuggest(idx, line.product_id, line.batch_no, line.customer_qty, line.customer_loose_qty);
                              }}
                              className="px-2 py-0.5 rounded text-xs font-semibold bg-accent-soft text-accent hover:bg-accent-soft border border-accent flex items-center gap-1 transition-colors"
                            >
                              <Sparkles className="w-3 h-3" />
                              Auto-Match (FIFO)
                            </button>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setFormLines((prev) => prev.filter((_, i) => i !== idx));
                                if (activeLineIndex >= formLines.length - 1) {
                                  setActiveLineIndex(Math.max(0, formLines.length - 2));
                                }
                              }}
                              className="text-danger hover:text-danger text-xs"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Right Pane: Matching Invoices & Allocations */}
              <div className="w-[55%] flex flex-col bg-surface-subtle overflow-hidden">
                <div className="p-2.5 bg-surface border-b border-line flex items-center justify-between text-xs">
                  <span className="font-semibold text-ink">
                    Invoice Allocations {activeLine ? `(${activeLine.product_name})` : ""}
                  </span>
                  {activeLine && (
                    <span className="text-xs text-ink-3">
                      Req: <strong>{formatPackQty(activeLine.customer_qty, activeLine.customer_loose_qty)}</strong> | Matched:{" "}
                      <strong className="text-accent">
                        {formatPackQty(
                          activeLine.allocations.reduce((s, a) => s + a.return_qty, 0),
                          activeLine.allocations.reduce((s, a) => s + (a.return_loose_qty || 0), 0)
                        )}
                      </strong>
                    </span>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                  {!activeLine ? (
                    <div className="py-12 text-center text-xs text-ink-2">
                      Select a product line on the left to inspect invoice allocations.
                    </div>
                  ) : activeLine.allocations.length === 0 ? (
                    <div className="rounded border border-dashed border-line bg-surface p-6 text-center space-y-2">
                      <AlertCircle className="w-6 h-6 text-warn mx-auto" />
                      <div className="text-xs font-semibold text-ink">No Invoices Matched Yet</div>
                      <p className="text-xs text-ink-2">
                        Click "Auto-Match (FIFO)" to automatically match against past sales invoices.
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          triggerAutoSuggest(
                            activeLineIndex,
                            activeLine.product_id,
                            activeLine.batch_no,
                            activeLine.customer_qty,
                            activeLine.customer_loose_qty
                          )
                        }
                        className="px-3 py-1.5 rounded bg-accent text-accent-ink text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-accent-hover transition-colors shadow-xs"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        Auto-Match Now
                      </button>
                    </div>
                  ) : (
                    activeLine.allocations.map((alloc, aIdx) => {
                      const sec34 = checkSec34TimeLimit(alloc.invoice_date);
                      return (
                        <div
                          key={alloc.id || aIdx}
                          className="rounded border border-line bg-surface p-3 shadow-xs space-y-2 text-xs"
                        >
                          <div className="flex items-start justify-between">
                            <div>
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-mono tabular-nums font-semibold text-accent">#{alloc.invoice_number}</span>
                                <span className="text-xs text-ink-2 font-mono tabular-nums">({alloc.invoice_date})</span>
                                {alloc.suggestion_method && (
                                  <span className="rounded-full bg-accent-soft px-1.5 py-0.2 text-xs font-semibold text-accent">
                                    {alloc.suggestion_method === "exact_batch" ? "Exact Batch" : "FIFO"}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleInspectMatchedInvoice(alloc.invoice_id)}
                                  className="inline-flex items-center gap-1 rounded bg-canvas hover:bg-accent-soft px-1.5 py-0.5 text-xs font-semibold text-accent border border-line transition-colors cursor-pointer"
                                  title="Inspect original sales invoice items"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                  <span>View Bill</span>
                                </button>
                              </div>
                              <div className="text-xs text-ink-2 mt-0.5">
                                Batch: <strong className="text-ink font-mono">{alloc.batch_no || "-"}</strong> | Exp: <span className="font-mono tabular-nums">{alloc.expiry_date || "-"}</span>
                              </div>
                            </div>
                            <div className="text-right">
                              <div className="font-semibold font-mono tabular-nums text-accent">
                                {formatINR(alloc.total_amount)}
                              </div>
                              <div className="text-xs text-ink-2 font-mono tabular-nums">
                                Rate: ₹{alloc.unit_price} · GST {alloc.gst_percent}%{" "}
                                {(alloc.is_tax_inclusive ??
                                alloc.total_amount <= alloc.return_qty * alloc.unit_price + 0.01)
                                  ? "included"
                                  : "extra"}
                              </div>
                            </div>
                          </div>

                          {sec34.isExpired && (
                            <div className="rounded bg-warn-bg border border-warn-line p-1.5 text-xs text-warn flex items-center gap-1 font-medium">
                              <AlertTriangle className="w-3.5 h-3.5 text-warn shrink-0" />
                              <span>{sec34.warning}</span>
                            </div>
                          )}

                          <div className="grid grid-cols-3 gap-2 pt-1 border-t border-line-soft text-xs">
                            <div>
                              <label className="block font-semibold text-ink-2">
                                Qty (Max: {formatPackQty(alloc.remaining_returnable_qty, alloc.remaining_returnable_loose_qty)})
                              </label>
                              <div className="flex gap-1">
                                <input
                                  type="number"
                                  min={0}
                                  aria-label="Packs to take from this bill"
                                  value={alloc.return_qty}
                                  onChange={(e) =>
                                    setAllocationQty(aIdx, parseInt(e.target.value) || 0, alloc.return_loose_qty || 0)
                                  }
                                  className="w-full min-w-0 rounded border border-line px-1.5 py-0.5 font-semibold text-center"
                                />
                                {(alloc.units_per_pack || 1) > 1 && (
                                  <input
                                    type="number"
                                    min={0}
                                    aria-label="Loose tablets to take from this bill"
                                    title="Loose"
                                    value={alloc.return_loose_qty || 0}
                                    onChange={(e) => setAllocationQty(aIdx, alloc.return_qty, parseInt(e.target.value) || 0)}
                                    className="w-full min-w-0 rounded border border-line px-1.5 py-0.5 font-semibold text-center"
                                  />
                                )}
                              </div>
                            </div>

                            <div>
                              <label className="block font-semibold text-ink-2">Condition</label>
                              <select
                                value={alloc.condition}
                                onChange={(e) => {
                                  const cond = e.target.value as ReturnCondition;
                                  setFormLines((prev) => {
                                    const u = [...prev];
                                    u[activeLineIndex].allocations[aIdx].condition = cond;
                                    return u;
                                  });
                                }}
                                className="w-full rounded border border-line px-1 py-0.5 bg-surface text-xs"
                              >
                                <option value="restock">Restock</option>
                                <option value="damaged">Damaged</option>
                                <option value="discard">Discard</option>
                              </select>
                            </div>

                            <div>
                              <label className="block font-semibold text-ink-2">Reason</label>
                              <select
                                value={alloc.reason}
                                onChange={(e) => {
                                  const r = e.target.value as ReturnReason;
                                  setFormLines((prev) => {
                                    const u = [...prev];
                                    u[activeLineIndex].allocations[aIdx].reason = r;
                                    return u;
                                  });
                                }}
                                className="w-full rounded border border-line px-1 py-0.5 bg-surface text-xs"
                              >
                                <option value="customer_return">Customer Return</option>
                                <option value="expired">Expired</option>
                                <option value="damaged">Damaged</option>
                                <option value="wrong_item">Wrong Item</option>
                                <option value="excess">Excess Supply</option>
                              </select>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            {/* Modal Footer / Summary Bar */}
            <div className="border-t border-line bg-canvas px-5 py-3 flex items-center justify-between text-xs">
              <div className="flex items-center gap-4">
                <div>
                  <span className="text-ink-2 block text-xs font-semibold ">Customer DN</span>
                  <span className="font-mono tabular-nums font-semibold text-ink">{formatINR(totalCustomerAmount)}</span>
                </div>
                <div className="h-6 w-px bg-line" />
                <div>
                  <span className="text-ink-2 block text-xs font-semibold ">Our Credit</span>
                  <span className="font-mono tabular-nums font-semibold text-accent">{formatINR(ourCalculatedTotal)}</span>
                </div>
                <div className="h-6 w-px bg-line" />
                <div>
                  <span className="text-ink-2 block text-xs font-semibold ">Variance</span>
                  <span
                    className={`font-mono tabular-nums font-semibold ${
                      Math.abs(totalVariance) > 0.01
                        ? totalVariance > 0
                          ? "text-danger"
                          : "text-warn"
                        : "text-accent"
                    }`}
                  >
                    {totalVariance > 0 ? "+" : ""}{formatINR(totalVariance)}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {selectedDn && (selectedDn.status === "received" || selectedDn.status === "under_verification") && (
                  <button
                    type="button"
                    onClick={() => setIsApprovalModalOpen(true)}
                    className="flex items-center gap-1.5 rounded bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover shadow-xs transition-colors"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Verify & Approve
                  </button>
                )}

                {selectedDn && (selectedDn.status === "approved" || selectedDn.status === "partially_approved") && (
                  <button
                    type="button"
                    onClick={() => setIsIssueModalOpen(true)}
                    className="flex items-center gap-1.5 rounded bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover shadow-xs transition-colors"
                  >
                    <Split className="h-3.5 w-3.5" />
                    Issue Credit Note(s)
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setIsFormOpen(false)}
                  className="rounded border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink hover:bg-canvas transition-colors"
                >
                  Close
                </button>

                <button data-enter-primary
                  type="button"
                  onClick={handleSaveDebitNote}
                  disabled={saving}
                  className="flex items-center gap-1.5 rounded bg-accent px-4 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50 shadow-xs transition-colors"
                >
                  <Check className="h-3.5 w-3.5" />
                  {saving ? "Saving..." : "Save Note"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Verify & Approve Sub-Modal ────────────────────────────────────────── */}
      {/* ── Verify & Approve Sub-Modal ────────────────────────────────────────── */}
      {isApprovalModalOpen && selectedDn && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-scrim p-4">
          <div className="w-full max-w-md rounded border border-line bg-surface p-5 shadow-2xl space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-semibold text-ink flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-accent" />
                Verify & Approve Debit Note
              </h4>
              <button onClick={() => setIsApprovalModalOpen(false)} className="text-ink-2 hover:text-ink transition-colors">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded bg-canvas p-3 text-xs space-y-1.5 border border-line font-mono tabular-nums">
              <div className="flex justify-between">
                <span className="text-ink-2 font-sans">Customer Stated:</span>
                <span className="font-semibold text-ink">{formatINR(selectedDn.customer_dn_amount)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-2 font-sans">Our Verified Amount:</span>
                <span className="font-semibold text-accent">
                  {formatINR(selectedDn.our_calculated_amount)}
                </span>
              </div>
              <div className="flex justify-between border-t border-line pt-1.5 font-semibold">
                <span className="text-ink-2 font-sans">Net Variance:</span>
                <span className={selectedDn.variance > 0 ? "text-danger" : "text-warn"}>
                  {selectedDn.variance > 0 ? "+" : ""}{formatINR(selectedDn.variance)}
                </span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-ink mb-1">Approval Notes</label>
              <textarea
                placeholder="Remarks regarding rate verification or variance resolution..."
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full rounded-input border border-line bg-surface p-2 text-xs text-ink focus:outline-none focus:border-accent"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-line">
              <button
                onClick={() => setIsApprovalModalOpen(false)}
                className="rounded border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink hover:bg-canvas transition-colors"
              >
                Cancel
              </button>
              <button data-enter-primary
                onClick={async () => {
                  try {
                    await customerDebitNoteService.approveDebitNote(selectedDn.id, {
                      notes,
                      approvedBy: "Store Manager",
                    });
                    showToast("Debit Note verified and approved", "success");
                    setIsApprovalModalOpen(false);
                    setIsFormOpen(false);
                    loadData();
                  } catch (err: any) {
                    showToast(err.message || "Failed to approve", "error");
                  }
                }}
                className="rounded bg-accent px-4 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover shadow-xs transition-colors"
              >
                Confirm Approval
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Issue Credit Note Sub-Modal ──────────────────────────────────────── */}
      {isIssueModalOpen && selectedDn && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-scrim p-4">
          <div className="w-full max-w-md rounded border border-line bg-surface p-5 shadow-2xl space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-semibold text-ink flex items-center gap-2">
                <Split className="h-4 w-4 text-accent" />
                Issue Credit Note(s)
              </h4>
              <button onClick={() => setIsIssueModalOpen(false)} className="text-ink-2 hover:text-ink transition-colors">
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs text-ink-2">
              Generates official GST Credit Note(s) (CN-26-27-XXXX), restores inventory to batch records, and updates customer balance.
            </p>

            <div className="rounded bg-accent-soft p-3 text-xs space-y-2 border border-accent">
              <div className="font-semibold text-ink">Credit Note Strategy:</div>
              <label className="flex items-center gap-2 cursor-pointer text-ink">
                <input
                  type="radio"
                  name="opt-modal"
                  checked={creditNoteOption === "B"}
                  onChange={() => setCreditNoteOption("B")}
                  className="text-accent focus:ring-accent"
                />
                <span>Option B: 1 Credit Note per Invoice (Portal Clean)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-ink">
                <input
                  type="radio"
                  name="opt-modal"
                  checked={creditNoteOption === "A"}
                  onChange={() => setCreditNoteOption("A")}
                  className="text-accent focus:ring-accent"
                />
                <span>Option A: Consolidated Credit Note</span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-line">
              <button
                onClick={() => setIsIssueModalOpen(false)}
                className="rounded border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink hover:bg-canvas transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleIssueCreditNotes}
                className="rounded bg-accent px-4 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover shadow-xs transition-colors"
              >
                Issue & Print
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Debit Notes Report Sub-Modal ─────────────────────────────────────── */}
      {isReportModalOpen && reportData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded border border-line bg-surface p-5 shadow-2xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-ink flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-accent" />
                Debit Notes Received & Ageing Report
              </h3>
              <button onClick={() => setIsReportModalOpen(false)} className="text-ink-2 hover:text-ink transition-colors">
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Metrics */}
            <div className="grid grid-cols-4 gap-3 text-xs">
              <div className="rounded border border-line bg-canvas p-2.5">
                <div className="text-xs text-ink-2 font-semibold ">Total Stated Value</div>
                <div className="text-sm font-semibold font-mono tabular-nums text-ink">
                  {formatINR(reportData.totals.total_dn_amount)}
                </div>
              </div>
              <div className="rounded border border-accent bg-accent-soft p-2.5">
                <div className="text-xs text-accent font-semibold ">Verified Credit</div>
                <div className="text-sm font-semibold font-mono tabular-nums text-accent">
                  {formatINR(reportData.totals.total_our_amount)}
                </div>
              </div>
              <div className="rounded border border-warn-line bg-warn-bg p-2.5">
                <div className="text-xs text-warn font-semibold ">Net Variance</div>
                <div className="text-sm font-semibold font-mono tabular-nums text-warn">
                  {formatINR(reportData.totals.total_variance)}
                </div>
              </div>
              <div className="rounded border border-line bg-canvas p-2.5">
                <div className="text-xs text-ink-2 font-semibold ">Pending Verification</div>
                <div className="text-sm font-semibold font-mono tabular-nums text-ink">
                  {reportData.totals.pending_count} note(s)
                </div>
              </div>
            </div>

            {/* Report Table */}
            <div className="flex-1 overflow-y-auto rounded border border-line">
              <table className="app-sheet w-full text-left text-xs">
                <thead className="bg-canvas font-semibold text-ink-2 sticky top-0 border-b border-line">
                  <tr>
                    <th className="px-3 py-2">DN No</th>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Customer</th>
                    <th className="px-3 py-2 text-right">Customer (₹)</th>
                    <th className="px-3 py-2 text-right">Verified (₹)</th>
                    <th className="px-3 py-2 text-right">Variance</th>
                    <th className="px-3 py-2 text-center">Ageing</th>
                    <th className="px-3 py-2 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/50">
                  {reportData.entries.map((e: any, idx: number) => (
                    <tr key={idx} className="hover:bg-canvas">
                      <td className="px-3 py-2 font-mono tabular-nums font-semibold text-accent">#{e.debit_note_number}</td>
                      <td className="px-3 py-2 text-ink-2 font-mono tabular-nums">{e.debit_note_date}</td>
                      <td className="px-3 py-2 font-medium text-ink">{e.customer_name}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-ink">{formatINR(e.customer_dn_amount)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-accent">
                        {formatINR(e.our_calculated_amount)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold">
                        {e.variance > 0 ? "+" : ""}{formatINR(e.variance)}
                      </td>
                      <td className="px-3 py-2 text-center">
                        <span
                          className={`rounded px-1.5 py-0.5 font-semibold text-xs ${
                            e.is_delayed_verification
                              ? "bg-danger-bg text-danger"
                              : "bg-canvas text-ink-2"
                          }`}
                        >
                          {e.ageing_days}d
                        </span>
                      </td>
                      <td className="px-3 py-2 text-center">{statusBadge(e.status)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex justify-end pt-1">
              <button
                onClick={() => setIsReportModalOpen(false)}
                className="rounded-lg bg-surface px-4 py-1.5 text-xs font-semibold text-ink hover:bg-surface-hover border border-line"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Matched Invoice Inspection Drawer/Modal */}
      {inspectedInvoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded bg-surface shadow-2xl border border-line overflow-hidden">
            <div className="flex items-center justify-between border-b border-line bg-canvas px-6 py-4">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-semibold text-ink">
                    Original Sales Invoice #{inspectedInvoice.invoice.invoice_number}
                  </h3>
                  <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent">
                    {inspectedInvoice.invoice.payment_mode?.toUpperCase() || "PAID"}
                  </span>
                </div>
                <p className="text-xs text-ink-2">
                  Date: <span className="font-mono tabular-nums">{inspectedInvoice.invoice.invoice_date}</span> • Customer: {inspectedInvoice.invoice.customer_name || "Cash Customer"}
                </p>
              </div>
              <button
                onClick={() => setInspectedInvoice(null)}
                className="rounded p-1.5 text-ink-2 hover:text-ink transition-colors"
              >
                ✕
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              <div className="rounded border border-line overflow-hidden">
                <table className="app-sheet w-full text-left text-xs">
                  <thead className="bg-canvas font-semibold text-ink-2 border-b border-line">
                    <tr>
                      <th className="px-3 py-2">Item Name</th>
                      <th className="px-3 py-2">Batch</th>
                      <th className="px-3 py-2">Expiry</th>
                      <th className="px-3 py-2 text-right">Qty</th>
                      <th className="px-3 py-2 text-right">Unit Rate</th>
                      <th className="px-3 py-2 text-right">GST %</th>
                      <th className="px-3 py-2 text-right">Tax (₹)</th>
                      <th className="px-3 py-2 text-right">Total (₹)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/50">
                    {inspectedInvoice.items.map((item, idx) => (
                      <tr key={idx} className="hover:bg-canvas">
                        <td className="px-3 py-2 font-medium text-ink">{item.product_name}</td>
                        <td className="px-3 py-2 font-mono text-ink-2">{item.batch_no || "-"}</td>
                        <td className="px-3 py-2 text-ink-2 font-mono tabular-nums">{item.expiry_date || "-"}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-ink">{formatPackQty(item.qty, item.loose_qty)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatINR(Number(item.unit_price))}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{item.gst_percent}%</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatINR((Number(item.cgst_amount || 0) + Number(item.sgst_amount || 0) + Number(item.igst_amount || 0)))}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-ink">{formatINR(Number(item.total_amount))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex justify-end gap-6 bg-canvas p-4 rounded border border-line text-xs font-mono tabular-nums">
                <div>
                  <span className="text-ink-2 font-sans">Subtotal:</span>{" "}
                  <span className="font-semibold text-ink">{formatINR(Number(inspectedInvoice.invoice.subtotal))}</span>
                </div>
                <div>
                  <span className="text-ink-2 font-sans">Total Tax:</span>{" "}
                  <span className="font-semibold text-ink">{formatINR(Number(inspectedInvoice.invoice.tax_total))}</span>
                </div>
                <div>
                  <span className="text-ink-2 font-sans">Grand Total:</span>{" "}
                  <span className="font-semibold text-accent text-sm">{formatINR(Number(inspectedInvoice.invoice.grand_total))}</span>
                </div>
              </div>
            </div>

            <div className="flex justify-end border-t border-line bg-canvas px-6 py-3">
              <button
                onClick={() => setInspectedInvoice(null)}
                className="rounded bg-accent px-4 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover shadow-xs transition-colors"
              >
                Close (Esc)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Print Preview Modal */}
      {previewModalState.isOpen && previewModalState.data && (
        <PrintPreviewModal
          isOpen={previewModalState.isOpen}
          onClose={() => setPreviewModalState({ isOpen: false, data: null })}
          docType="credit_note"
          title={previewModalState.title || "Credit Note Preview"}
          data={previewModalState.data}
          initialFormat="a4"
          customerPhone={previewModalState.data.customer_phone}
        />
      )}
    </div>
  );
};
