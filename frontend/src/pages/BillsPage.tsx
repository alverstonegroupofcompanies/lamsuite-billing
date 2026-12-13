import React, { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import {
  Search,
  Calendar,
  Filter,
  Receipt,
  FileText,
  Printer,
  Download,
  Share2,
  Copy,
  Edit,
  XCircle,
  CheckCircle,
  ArrowLeft,
  AlertCircle,
  Eye,
  UserCheck,
  RefreshCw,
  FolderOpen,
  ExternalLink,
  CreditCard,
  PlusCircle,
  Check,
  Send,
} from "lucide-react";
import {
  invoiceManagementService,
  type InvoiceRecord,
  type InvoiceItemRecord,
  type InvoiceAuditEntry,
  type InvoiceEditApproval,
} from "../lib/billing/invoiceManagementService";
import {
  printingEngine,
  generateWhatsAppShareUrl,
  generateEmailShareUrl,
  type InvoicePrintData,
} from "../lib/printing/printingEngine";
import { whatsappService } from "../lib/integrations/whatsappService";
import { isTauri } from "../lib/ipc/ipcBridge";
import { posCartService } from "../lib/billing/posCartService";
import { stateLabel } from "../lib/gst/stateCodes";
import { productsStore, formatExpiryDisplay, type ProductBatch, type ProductItem } from "../lib/masters/productsStore";
import {
  companySettingsService,
} from "../lib/settings/companySettingsService";
import { listBills } from "../lib/data/serverInvoice";
import { storeRegistryService, type RegisteredStoreRecord } from "../lib/auth/storeRegistryService";
import { storeDeviceService, type StoreDeviceProfile } from "../lib/auth/storeDeviceService";
import { counterSessionService } from "../lib/auth/counterSessionService";
import { partiesStore } from "../lib/masters/partiesStore";
import { PrintPreviewModal } from "../components/PrintPreviewModal";
import { WhatsAppDispatchDialog } from "../components/WhatsAppDispatchDialog";
import { InvoiceApprovalDialog } from "../components/InvoiceApprovalDialog";
import { ModalLayer } from "../lib/modal/CentralModalManager";
import { shortcutDispatcher } from "../lib/keyboard/shortcutDispatcher";
import { shortcutLabel } from "../lib/keyboard/centralKeyMap";
import { userPreferencesService } from "../lib/settings/userPreferencesService";
import { addDaysToDateString, getStoreTimezone, storeToday, toStoreDateString } from "../lib/dateTimeUtils";
import {
  BILLS_PAYMENT_MODES,
  BILLS_PERIODS,
  BILLS_PINNED_PERIOD_KEY,
  BILLS_STATUSES,
  cycleValue,
  resolveBillsPeriod,
  type BillsPeriod,
} from "../lib/billing/billsFilterService";
import type { InvoiceApprovalGrant } from "../lib/billing/invoiceApprovalService";
import {
  listSellerSendTargets,
  sendInvoiceToStore,
  type InterStoreLink,
} from "../lib/sales/interStoreSendService";

const formatComplianceDate = (value?: string): string => {
  if (!value) return "—";
  const d = new Date(value);
  if (isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-GB").replace(/\//g, "-");
};

const hasComplianceData = (inv: InvoiceRecord): boolean =>
  Boolean(
    inv.irn ||
      inv.ewb_number ||
      inv.irn_status ||
      inv.ewb_status ||
      inv.irn_applicable ||
      inv.ewb_applicable
  );

const complianceStatusClass = (status?: string): string => {
  const s = (status || "").toLowerCase();
  if (s.includes("cancelled") || s.includes("failed")) return "bg-rose-100 text-rose-800";
  if (s.includes("generated") || s.includes("active")) return "bg-emerald-100 text-emerald-800";
  if (s.includes("expired") || s.includes("pending")) return "bg-amber-100 text-amber-800";
  return "bg-slate-100 text-slate-700";
};

const sumCollectedTenders = (inv: InvoiceRecord): number => {
  const active = (inv.payments || []).filter((p) => p.status !== "refunded");
  const amount =
    active.length > 0
      ? active.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
      : Number(inv.paid_amount) || 0;
  return Math.round(amount * 100) / 100;
};

// B8b: nobody signs in at the till, so what it remembers belongs to the counter.
const billsPrefScope = (): string => {
  const counterId = counterSessionService.state().counterId;
  return counterId ? `cntr_${counterId}` : "";
};

const resolveInitialBillsPeriod = (): BillsPeriod => {
  let pinned: unknown;
  try {
    const scope = billsPrefScope();
    const preferences = scope ? userPreferencesService.get(scope) : {};
    pinned = preferences[BILLS_PINNED_PERIOD_KEY];
  } catch {
    // Preferences are optional; fall through to the owner default.
  }
  const configured = companySettingsService.getSettings()?.workspace?.billsDefaultPeriod;
  return resolveBillsPeriod(pinned, configured);
};

export const BillsPage: React.FC = () => {
  const navigate = useNavigate();

  // State
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedIndex, setSelectedIndex] = useState(0);

  // Store & Device Diagnostics State
  const [activeStore, setActiveStore] = useState<RegisteredStoreRecord | null>(storeRegistryService.getActiveStore());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [serverTotalCount, setServerTotalCount] = useState<number | null>(null);
  const [serverTotalStoreInvoices, setServerTotalStoreInvoices] = useState<number | null>(null);

  // Pagination State
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [perPage, setPerPage] = useState<number>(50);
  const [totalPages, setTotalPages] = useState<number>(1);

  // Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [dateRange, setDateRange] = useState<BillsPeriod>(() => resolveInitialBillsPeriod());
  const [paymentModeFilter, setPaymentModeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");

  // Selected Detail Modal
  const [selectedInvoice, setSelectedInvoice] = useState<InvoiceRecord | null>(null);
  const [selectedInvoiceItems, setSelectedInvoiceItems] = useState<InvoiceItemRecord[]>([]);
  const [selectedInvoiceAudit, setSelectedInvoiceAudit] = useState<InvoiceAuditEntry[]>([]);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);

  // Manager / admin approval gate for edit and cancellation
  const [approvalAction, setApprovalAction] = useState<"edit" | "cancel">("edit");
  const [isApprovalModalOpen, setIsApprovalModalOpen] = useState(false);

  // Receive Payment Dialog
  const [isReceivePaymentModalOpen, setIsReceivePaymentModalOpen] = useState(false);
  const [receiptMode, setReceiptMode] = useState("Cash");
  const [receiptAmount, setReceiptAmount] = useState(0);
  const [receiptReference, setReceiptReference] = useState("");
  const [receiptNotes, setReceiptNotes] = useState("");
  const [isSubmittingReceipt, setIsSubmittingReceipt] = useState(false);

  // Notification Toast
  interface NotificationAction {
    label: string;
    icon?: "open" | "folder";
    onClick: () => void;
  }
  const [notification, setNotification] = useState<{
    message: string;
    type: "success" | "error";
    actions?: NotificationAction[];
  } | null>(null);

  const [isWhatsAppDialogOpen, setIsWhatsAppDialogOpen] = useState(false);

  // Send to Store (inter-store trading, seller side)
  const sendLinksCacheRef = useRef<InterStoreLink[] | null>(null);
  const [isSendDialogOpen, setIsSendDialogOpen] = useState(false);
  const [sendTargets, setSendTargets] = useState<InterStoreLink[]>([]);
  const [sendTargetId, setSendTargetId] = useState<number | null>(null);
  const [isLoadingSendTargets, setIsLoadingSendTargets] = useState(false);
  const [isSendingToStore, setIsSendingToStore] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const tableRef = useRef<HTMLTableSectionElement>(null);

  const showNotification = (
    message: string,
    type: "success" | "error" = "success",
    actions?: NotificationAction[]
  ) => {
    setNotification({ message, type, actions });
    setTimeout(() => setNotification(null), actions && actions.length > 0 ? 8000 : 3500);
  };

  const [isRefreshingServer, setIsRefreshingServer] = useState(false);

  // Subscribe to store registry changes and load on mount
  useEffect(() => {
    let mounted = true;
    storeRegistryService.loadRegistry().then(() => {
      if (!mounted) return;
      const current = storeRegistryService.getActiveStore();
      setActiveStore(current);
    });
    const unsub = storeRegistryService.onRegistryChange(() => {
      if (!mounted) return;
      const current = storeRegistryService.getActiveStore();
      setActiveStore(current);
    });
    return () => {
      mounted = false;
      unsub();
    };
  }, []);

  const loadInvoices = async (page = currentPage): Promise<boolean> => {
    setLoading(true);
    setLoadError(null);
    try {
      const reg = activeStore || storeRegistryService.getActiveStore();
      const activeStoreId = String(reg?.id || counterSessionService.state().storeId || "");

      if (!activeStore) {
        const found = storeRegistryService.getStores().find((s) => String(s.id) === activeStoreId) || reg;
        if (found) {
          setActiveStore(found);
        }
      }

      const settings = companySettingsService.getSettings();
      const storeTimeZone = getStoreTimezone(settings);
      const todayStr = storeToday(settings);
      const yesterdayStr = addDaysToDateString(todayStr, -1);
      const sevenDaysAgoStr = addDaysToDateString(todayStr, -6);
      const monthStartStr = `${todayStr.slice(0, 7)}-01`;
      const lastDayOfMonth = new Date(
        Date.UTC(Number(todayStr.slice(0, 4)), Number(todayStr.slice(5, 7)), 0)
      ).getUTCDate();
      const monthEndStr = `${todayStr.slice(0, 7)}-${String(lastDayOfMonth).padStart(2, "0")}`;

      let startDate: string | undefined;
      let endDate: string | undefined;

      if (dateRange === "today") {
        startDate = todayStr;
        endDate = todayStr;
      } else if (dateRange === "yesterday") {
        startDate = yesterdayStr;
        endDate = yesterdayStr;
      } else if (dateRange === "last7days") {
        startDate = sevenDaysAgoStr;
        endDate = todayStr;
      } else if (dateRange === "month") {
        startDate = monthStartStr;
        endDate = monthEndStr;
      }

      // ONL-002: the register is the store's list. A till that cannot reach the store
      // has no register to show, rather than the bills it happened to keep.
      const list = await listBills(
        {
          page,
          perPage,
          startDate,
          endDate,
          status: statusFilter,
          paymentMode: paymentModeFilter,
          search: searchQuery,
          timeZone: storeTimeZone,
        },
        { timeoutMs: 8000 }
      );

      setInvoices(list.bills);
      setServerTotalCount(list.total);
      setServerTotalStoreInvoices(list.totalStoreBills);
      setTotalPages(list.lastPage);
      setCurrentPage(page);
      setSelectedIndex(0);
      return true;
    } catch (err) {
      console.error("[loadInvoices error]", err);
      setInvoices([]);
      setLoadError(err instanceof Error ? err.message : "The store did not answer");
      showNotification("Failed to load invoices", "error");
      return false;
    } finally {
      setLoading(false);
    }
  };

  const handleRefreshSync = async () => {
    setIsRefreshingServer(true);
    try {
      const ok = await loadInvoices(currentPage);
      showNotification(
        ok ? "Refreshed invoice register from server." : "The store could not answer; the register is unchanged.",
        ok ? "success" : "error"
      );
    } finally {
      setIsRefreshingServer(false);
    }
  };

  const formatDisplayDate = (inv: InvoiceRecord) => {
    const storeTimeZone = getStoreTimezone(companySettingsService.getSettings());
    const dateOnly = toStoreDateString(inv.invoice_date || "", storeTimeZone);
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) {
      return new Date(`${dateOnly}T00:00:00Z`).toLocaleDateString("en-IN", {
        timeZone: "UTC",
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
    }
    if (inv.created_at) {
      return new Date(inv.created_at).toLocaleDateString("en-IN", {
        timeZone: storeTimeZone,
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
    }
    return "-";
  };

  const formatDisplayTime = (inv: InvoiceRecord) => {
    const timestamp = inv.created_at || (inv.invoice_date ? new Date(inv.invoice_date).getTime() : 0);
    if (timestamp) {
      try {
        const d = new Date(timestamp);
        if (!isNaN(d.getTime())) {
          return d.toLocaleTimeString("en-IN", {
            timeZone: getStoreTimezone(companySettingsService.getSettings()),
            hour: "2-digit",
            minute: "2-digit",
          });
        }
      } catch {}
    }
    return "";
  };

  useEffect(() => {
    loadInvoices();
  }, [activeStore?.id, dateRange, paymentModeFilter, statusFilter]);

  // Debounced search
  useEffect(() => {
    const timer = setTimeout(() => {
      loadInvoices();
    }, 200);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Keyboard navigation
  useEffect(() => {
    const isOverlayOpen =
      isDetailModalOpen || isApprovalModalOpen || isReceivePaymentModalOpen;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isOverlayOpen) return;

      // Escape navigates back to POS billing
      if (e.key === "Escape") {
        e.preventDefault();
        navigate("/pos");
        return;
      }

      // F1 navigates to POS
      if (e.key === "F1") {
        e.preventDefault();
        navigate("/pos");
        return;
      }

      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }

      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (invoices.length > 0) {
          setSelectedIndex((prev) => Math.min(prev + 1, invoices.length - 1));
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (invoices.length > 0) {
          setSelectedIndex((prev) => Math.max(prev - 1, 0));
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        const selected = invoices[selectedIndex];
        if (selected) {
          openDetailModal(selected);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    isDetailModalOpen,
    isApprovalModalOpen,
    isReceivePaymentModalOpen,
    invoices,
    selectedIndex,
    navigate,
  ]);

  // Register the bills-scope filter chords with the central dispatcher.
  useEffect(() => {
    const isOverlayOpen =
      isDetailModalOpen || isApprovalModalOpen || isReceivePaymentModalOpen;

    const applyPeriod = (next: BillsPeriod) => {
      setDateRange(next);
      const scope = billsPrefScope();
      if (scope) {
        void userPreferencesService.set(scope, BILLS_PINNED_PERIOD_KEY, next).catch(() => undefined);
      }
    };

    return shortcutDispatcher.register({
      id: "bills-filters",
      scope: "bills",
      isActive: () => !isOverlayOpen,
      handlers: {
        periodNext: () => {
          applyPeriod(cycleValue(BILLS_PERIODS, dateRange, 1));
          return true;
        },
        periodPrev: () => {
          applyPeriod(cycleValue(BILLS_PERIODS, dateRange, -1));
          return true;
        },
        filterPayment: () => {
          setPaymentModeFilter((current) => cycleValue(BILLS_PAYMENT_MODES, current, 1));
          return true;
        },
        filterStatus: () => {
          setStatusFilter((current) => cycleValue(BILLS_STATUSES, current, 1));
          return true;
        },
      },
    });
  }, [
    dateRange,
    isDetailModalOpen,
    isApprovalModalOpen,
    isReceivePaymentModalOpen,
  ]);

  // Auto-scroll selected row into view
  useEffect(() => {
    if (tableRef.current && tableRef.current.children[selectedIndex]) {
      const row = tableRef.current.children[selectedIndex] as HTMLElement;
      row.scrollIntoView({ block: "nearest" });
    }
  }, [selectedIndex]);

  const openDetailModal = async (invoice: InvoiceRecord) => {
    let details: Awaited<ReturnType<typeof invoiceManagementService.getInvoiceWithDetails>>;
    try {
      details = await invoiceManagementService.getInvoiceWithDetails(invoice.id);
    } catch (err) {
      showNotification(err instanceof Error ? err.message : "The store could not answer", "error");
      return;
    }
    if (!details) {
      showNotification("Could not load invoice details", "error");
      return;
    }
    if (!details.invoice.customer_phone) {
      if (invoice.customer_phone) {
        details.invoice.customer_phone = invoice.customer_phone;
      } else if (details.invoice.customer_id) {
        const cust = await partiesStore.getCustomerById(details.invoice.customer_id);
        if (cust?.phone) {
          details.invoice.customer_phone = cust.phone;
        }
      } else if (details.invoice.customer_name && details.invoice.customer_name.toLowerCase() !== "walk-in customer") {
        const matches = await partiesStore.searchCustomers(details.invoice.customer_name);
        if (matches[0]?.phone) {
          details.invoice.customer_phone = matches[0].phone;
        }
      }
    }
    setSelectedInvoice(details.invoice);
    setSelectedInvoiceItems(details.items);
    setSelectedInvoiceAudit(details.auditLog);
    setIsDetailModalOpen(true);

    // Compliance references are recorded in the admin panel after the bill is
    // synced, so pull the authoritative registry entry whenever the server is reachable.
    if (details.invoice.module_key !== "quotation") {
      invoiceManagementService
        .refreshCompliance(
          details.invoice.server_id
            ? String(details.invoice.server_id)
            : details.invoice.invoice_number || details.invoice.id
        )
        .then((compliance) => {
          if (!compliance) return;
          setSelectedInvoice((prev) =>
            prev && String(prev.id) === String(details.invoice.id) ? { ...prev, ...compliance } : prev
          );
        })
        .catch(() => undefined);
    }
  };

  const buildPrintData = (invoice: InvoiceRecord, items: InvoiceItemRecord[]): InvoicePrintData => {
    const header = companySettingsService.getStorePrintHeader();
    return {
      invoice_number: invoice.invoice_number + (invoice.is_revised ? " (Revised)" : ""),
      invoice_date: invoice.invoice_date,
      document_title: invoice.module_key === "quotation" ? "QUOTATION" : "TAX INVOICE",
      store_name: header.store_name,
      store_address: header.store_address,
      store_phone: header.store_phone,
      store_email: header.store_email,
      store_gstin: header.store_gstin,
      store_type: header.store_type,
      gst_type: (invoice as any).gst_type || header.gst_type,
      drug_license_numbers: header.drug_license_numbers,
      fssai_no: header.fssai_no,
      place_of_supply: invoice.place_of_supply || stateLabel(companySettingsService.getSettings().state_code),
      customer_name: invoice.customer_name || "Walk-in Customer",
      customer_phone: invoice.customer_phone || (invoice as any).customer?.phone || "",
      customer_gstin: invoice.customer_gstin || (invoice as any).customer?.gstin || undefined,
      customer_address: invoice.customer_address || (invoice as any).customer?.address || undefined,
      payment_mode: invoice.payment_mode || "Cash",
      payment_status: (invoice as any).payment_status || "Paid",
      lines: items.map((it) => ({
        description: it.product_name,
        hsn_code: (it as any).hsn_code || "300490",
        batch_no: it.batch_no,
        expiry_date: it.expiry_date,
        qty: it.qty,
        loose_qty: it.loose_qty,
        free_qty: (it as any).free_qty || 0,
        free_loose_qty: (it as any).free_loose_qty || 0,
        rate: it.unit_price,
        gst_percent: it.gst_percent,
        amount: it.total_amount,
      })),
      subtotal: invoice.subtotal,
      tax_total: invoice.tax_total,
      round_off: invoice.round_off,
      grand_total: invoice.grand_total,
      payments: invoice.payments?.map((p) => ({
        mode: p.payment_mode,
        amount: p.amount,
        reference: p.reference_no,
        status: p.status,
      })),
      upi_vpa: header.upi_vpa,
      terms_and_conditions: header.terms_and_conditions,
      jurisdiction_note: header.jurisdiction_note,
      irn: invoice.irn || undefined,
      irn_ack_no: invoice.irn_ack_no || undefined,
      irn_ack_date: invoice.irn_ack_date ? formatComplianceDate(invoice.irn_ack_date) : undefined,
      ewb_number: invoice.ewb_number || undefined,
      ewb_valid_until: invoice.ewb_valid_until ? formatComplianceDate(invoice.ewb_valid_until) : undefined,
    };
  };

  const handleOpenReceivePayment = () => {
    if (!selectedInvoice) return;
    const paidSoFar = sumCollectedTenders(selectedInvoice);
    const balanceRemaining = Math.max(
      0,
      Math.round((selectedInvoice.grand_total - paidSoFar + Number.EPSILON) * 100) / 100
    );
    setReceiptAmount(balanceRemaining);
    setReceiptMode("Cash");
    setReceiptReference("");
    setReceiptNotes("");
    setIsReceivePaymentModalOpen(true);
  };

  const handleRecordReceipt = async () => {
    if (!selectedInvoice) return;
    if (receiptAmount <= 0) {
      showNotification("Receipt amount must be greater than 0", "error");
      return;
    }
    setIsSubmittingReceipt(true);
    try {
      const res = await invoiceManagementService.recordInvoiceReceipt(selectedInvoice.id, {
        mode: receiptMode,
        amount: receiptAmount,
        reference_no: receiptReference || undefined,
        notes: receiptNotes || undefined,
      });
      if (res.success) {
        showNotification("Payment receipt recorded successfully!", "success");
        setIsReceivePaymentModalOpen(false);
        const updated = await invoiceManagementService.getInvoiceWithDetails(selectedInvoice.id);
        if (updated) {
          setSelectedInvoice(updated.invoice);
          setSelectedInvoiceItems(updated.items);
          setSelectedInvoiceAudit(updated.auditLog);
        }
        loadInvoices();
      }
    } catch (e: any) {
      showNotification(e.message || "Failed to record payment", "error");
    } finally {
      setIsSubmittingReceipt(false);
    }
  };

  // Print Preview Modal State
  const [previewModalState, setPreviewModalState] = useState<{
    isOpen: boolean;
    data: InvoicePrintData | null;
    initialFormat?: "a4" | "half_a4" | "thermal_80mm" | "thermal_58mm";
    title?: string;
  }>({
    isOpen: false,
    data: null,
  });

  // Actions
  const handleReprint = async () => {
    if (!selectedInvoice) return;
    const printData = buildPrintData(selectedInvoice, selectedInvoiceItems);
    setPreviewModalState({
      isOpen: true,
      data: printData,
      title: `Print Preview - #${selectedInvoice.invoice_number}`,
    });
  };

  const handleSavePdf = async () => {
    if (!selectedInvoice) return;
    const printData = buildPrintData(selectedInvoice, selectedInvoiceItems);
    const res = await printingEngine.exportToPdf(printData);
    if (res.cancelled) return;
    if (res.success && res.file_path) {
      showNotification(`Saved to: ${res.file_path}`, "success");
    } else {
      showNotification(res.error || "Failed to save PDF", "error");
    }
  };

  const handleWhatsAppShare = () => {
    if (!selectedInvoice) return;
    setIsWhatsAppDialogOpen(true);
  };

  const sendWhatsAppTo = async (phone: string) => {
    if (!selectedInvoice) return { success: false as const, error: "No bill selected." };
    const printData = buildPrintData(selectedInvoice, selectedInvoiceItems);
    try {
      const res = await whatsappService.dispatchInvoice(phone, printData);
      if (res.success) {
        showNotification(`Invoice #${selectedInvoice.invoice_number} sent to ${phone} on WhatsApp!`, "success");
        return { success: true as const };
      }
      return { success: false as const, error: res.error || "Failed to dispatch WhatsApp bill via OpenWA" };
    } catch (err: any) {
      return { success: false as const, error: err?.message || "Error dispatching WhatsApp bill via OpenWA" };
    }
  };

  const handleEmailShare = () => {
    if (!selectedInvoice) return;
    const printData = buildPrintData(selectedInvoice, selectedInvoiceItems);
    const url = generateEmailShareUrl("customer@example.com", printData);
    if (isTauri()) {
      import("@tauri-apps/api/shell").then(({ open }) => open(url)).catch(() => window.open(url, "_blank"));
    } else {
      window.open(url, "_blank");
    }
    showNotification("Email client opened");
  };

  const handleDuplicateAsNewBill = async () => {
    if (!selectedInvoice || selectedInvoiceItems.length === 0) return;

    // Clear cart and populate with selected invoice items
    posCartService.clearCart();
    posCartService.setCustomer(
      selectedInvoice.customer_id || "",
      selectedInvoice.customer_name || "Walk-in Customer",
      selectedInvoice.customer_gstin || "",
      selectedInvoice.place_of_supply || stateLabel(companySettingsService.getSettings().state_code),
      selectedInvoice.customer_phone || ""
    );

    for (const it of selectedInvoiceItems) {
      const batches: ProductBatch[] = await productsStore.getBatchesForProduct(it.product_id, false);
      const batch: ProductBatch = batches.find((b: ProductBatch) => b.batch_no === it.batch_no) || {
        id: `batch_${it.product_id}_${it.batch_no}`,
        product_id: it.product_id,
        batch_no: it.batch_no,
        expiry_date: it.expiry_date,
        stock_qty: 100,
        mrp: it.mrp || it.unit_price,
        selling_rate: it.unit_price,
      };

      const productItem: ProductItem = {
        id: it.product_id,
        name: it.product_name,
        barcode: "",
        mrp: it.mrp || it.unit_price,
        sel_rate: it.unit_price,
        gst_percent: it.gst_percent,
        hsn_sac_code: it.hsn_code,
        units_per_pack: it.units_per_pack || 1,
        is_active: true,
      };

      const added = posCartService.addProductToCart(productItem, batch, it.qty, it.loose_qty);
      if (it.free_qty || it.free_loose_qty) {
        posCartService.updateLineFreeQuantity(added.line.id, it.free_qty || 0, it.free_loose_qty || 0);
      }
    }

    setIsDetailModalOpen(false);
    navigate("/pos");
  };

  const openApprovalDialog = (action: "edit" | "cancel") => {
    if (!selectedInvoice) return;
    if (selectedInvoice.status === "cancelled") {
      showNotification("Cancelled invoices cannot be modified.", "error");
      return;
    }
    setApprovalAction(action);
    setIsApprovalModalOpen(true);
  };

  const handleApproved = async (grant: InvoiceApprovalGrant, reason: string) => {
    if (!selectedInvoice) return;
    setIsApprovalModalOpen(false);

    if (approvalAction === "edit") {
      setIsDetailModalOpen(false);
      navigate(`/pos?edit=${selectedInvoice.id}`);
      return;
    }

    const approval: InvoiceEditApproval = {
      id: grant.id,
      token: grant.token,
      mode: grant.mode,
      approvedByName: grant.approvedByName,
    };
    try {
      await invoiceManagementService.cancelInvoice(
        selectedInvoice.id,
        reason,
        grant.approvedByName || "Manager",
        approval
      );
      showNotification(`Invoice ${selectedInvoice.invoice_number} cancelled. Stock restored.`);
      setIsDetailModalOpen(false);
      loadInvoices();
    } catch (err) {
      showNotification(err instanceof Error ? err.message : "Error cancelling bill", "error");
    }
  };

  // Send the selected bill to a linked buyer store. Send-once is the server's rule:
  // a retry answers 200 with the same document and is shown as "already sent".
  const handleOpenSendToStore = async () => {
    if (!selectedInvoice) return;
    if (selectedInvoice.module_key === "quotation" || selectedInvoice.status === "cancelled") return;
    if (isLoadingSendTargets || isSendingToStore) return;
    setIsLoadingSendTargets(true);
    try {
      let targets = sendLinksCacheRef.current;
      if (!targets) {
        targets = await listSellerSendTargets();
        sendLinksCacheRef.current = targets;
      }
      if (targets.length === 0) {
        showNotification(
          "No linked stores to send bills to. Ask the owner to link this store with a buyer store in the admin panel.",
          "error"
        );
        return;
      }
      setSendTargets(targets);
      setSendTargetId(targets[0].counterpart.store_id);
      setIsSendDialogOpen(true);
    } catch (err) {
      showNotification(err instanceof Error ? err.message : "Could not load linked stores", "error");
    } finally {
      setIsLoadingSendTargets(false);
    }
  };

  const handleConfirmSendToStore = async () => {
    if (!selectedInvoice || sendTargetId === null || isSendingToStore) return;
    const target = sendTargets.find((t) => t.counterpart.store_id === sendTargetId);
    if (!target) return;
    const invoiceServerId = selectedInvoice.server_id ?? Number(selectedInvoice.id);
    if (!Number.isFinite(invoiceServerId) || invoiceServerId <= 0) {
      showNotification("This bill is not on the store's book yet, so it cannot be sent to another store.", "error");
      return;
    }
    setIsSendingToStore(true);
    try {
      const outcome = await sendInvoiceToStore(
        invoiceServerId,
        target.counterpart.store_id,
        selectedInvoice.external_id || selectedInvoice.id
      );
      const storeName = outcome.document?.buyer_store?.name || target.counterpart.name;
      if (outcome.alreadySent) {
        showNotification(`Already sent to ${storeName} — status ${outcome.document?.status || "sent"}`, "success");
      } else {
        showNotification(`Sent ${selectedInvoice.invoice_number} to ${storeName}`, "success");
      }
      setIsSendDialogOpen(false);
    } catch (err) {
      showNotification(err instanceof Error ? err.message : "The store refused the send.", "error");
    } finally {
      setIsSendingToStore(false);
    }
  };

  // The send chord lives in the bills scope but only claims the key while the
  // detail modal is open and no other overlay sits on top of it.
  useEffect(() => {
    return shortcutDispatcher.register({
      id: "bills-detail-send",
      scope: "bills",
      isActive: () =>
        isDetailModalOpen &&
        !isApprovalModalOpen &&
        !isReceivePaymentModalOpen &&
        !isSendDialogOpen,
      handlers: {
        sendToStore: () => {
          void handleOpenSendToStore();
          return true;
        },
      },
    });
  }, [
    isDetailModalOpen,
    isApprovalModalOpen,
    isReceivePaymentModalOpen,
    isSendDialogOpen,
    selectedInvoice,
    isLoadingSendTargets,
    isSendingToStore,
    sendTargets,
    sendTargetId,
  ]);

  return (
    <div className="flex h-full flex-col gap-3 font-sans">
      {/* Toast Notification */}
      {notification && (
        <div
          className={`fixed top-4 right-4 z-50 flex flex-col gap-2 rounded-xl p-3.5 text-xs font-semibold shadow-2xl transition-all max-w-lg border ${
            notification.type === "success"
              ? "bg-slate-900 text-slate-100 border-emerald-500/50"
              : "bg-red-800 text-white border-red-600"
          }`}
        >
          <div className="flex items-start gap-2.5">
            {notification.type === "success" ? (
              <CheckCircle className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="h-4 w-4 text-red-200 shrink-0 mt-0.5" />
            )}
            <div className="flex-1 overflow-hidden">
              <p className="font-medium break-all leading-relaxed">{notification.message}</p>
            </div>
            <button
              onClick={() => setNotification(null)}
              className="text-slate-400 hover:text-white p-0.5 cursor-pointer ml-1"
            >
              <XCircle className="h-3.5 w-3.5" />
            </button>
          </div>

          {notification.actions && notification.actions.length > 0 && (
            <div className="flex items-center gap-2 pt-2 border-t border-slate-700/60 mt-0.5">
              {notification.actions.map((act, i) => (
                <button
                  key={i}
                  onClick={act.onClick}
                  className="flex items-center gap-1.5 rounded-md bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-[11px] font-bold text-emerald-400 border border-slate-700 shadow-xs cursor-pointer transition-colors"
                >
                  {act.icon === "folder" ? (
                    <FolderOpen className="h-3 w-3" />
                  ) : (
                    <ExternalLink className="h-3 w-3" />
                  )}
                  <span>{act.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Top Header & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 shadow-2xs">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate("/pos")}
            className="flex items-center gap-1.5 rounded-[10px] border border-[var(--color-border)] px-3 py-1.5 text-xs font-semibold text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer transition-colors"
            title="Return to POS Billing (Esc)"
          >
            <ArrowLeft className="h-4 w-4 text-[var(--color-text-muted)]" />
            <span>Back to POS (Esc)</span>
          </button>
          <div className="h-6 w-px bg-[var(--color-border)]" />
          <div>
            <h1 className="text-sm font-bold text-[var(--color-text)] flex items-center gap-2">
              <Receipt className="h-4 w-4 text-[var(--color-accent)]" />
              <span>Invoices & Past Bills Register</span>
            </h1>
            <p className="text-[11px] text-[var(--color-text-muted)]">
              Search, reprint, audit, edit, or cancel customer tax invoices offline.
            </p>
          </div>
        </div>

        {/* Global Search Input */}
        <div className="relative w-80">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-[var(--color-text-faint)]" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search invoice no, customer, mobile, product..."
            className="w-full rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] py-1.5 pl-9 pr-3 text-xs text-[var(--color-text)] placeholder-[var(--color-text-muted)] focus:border-[var(--color-accent)] focus:outline-none"
          />
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-2 shadow-2xs">
        {/* Date Range Chips */}
        <div
          className="flex items-center gap-1.5"
          title={`Previous period (${shortcutLabel("periodPrev", "bills")}) / Next period (${shortcutLabel("periodNext", "bills")})`}
        >
          <span className="text-[11px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider mr-1">Period:</span>
          {(
            [
              { id: "today", label: "Today" },
              { id: "yesterday", label: "Yesterday" },
              { id: "last7days", label: "Last 7 Days" },
              { id: "month", label: "This Month" },
              { id: "all", label: "All Time" },
            ] as const
          ).map((chip) => (
            <button
              key={chip.id}
              onClick={() => {
                setDateRange(chip.id);
                const scope = billsPrefScope();
                if (scope) {
                  void userPreferencesService
                    .set(scope, BILLS_PINNED_PERIOD_KEY, chip.id)
                    .catch(() => undefined);
                }
              }}
              title={`Show ${chip.label} (remembered as this counter's default period)`}
              className={`rounded-[8px] px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                dateRange === chip.id
                  ? "bg-[var(--color-accent)] text-white shadow-2xs"
                  : "bg-[var(--color-surface-subtle)] text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
              }`}
            >
              {chip.label}
            </button>
          ))}
        </div>

        {/* Mode & Status Filters */}
        <div className="flex items-center gap-3">
          <div
            className="flex items-center gap-1.5 text-xs text-[var(--color-text-muted)]"
            title={`Cycle payment filter (${shortcutLabel("filterPayment", "bills")})`}
          >
            <span className="text-[11px] font-bold uppercase tracking-wider">Payment:</span>
            <select
              value={paymentModeFilter}
              onChange={(e) => setPaymentModeFilter(e.target.value)}
              className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-xs font-medium text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
            >
              {BILLS_PAYMENT_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {mode === "all" ? "All Modes" : mode}
                </option>
              ))}
            </select>
          </div>

          <div
            className="flex items-center gap-1.5 text-xs text-[var(--color-text-muted)]"
            title={`Cycle status filter (${shortcutLabel("filterStatus", "bills")})`}
          >
            <span className="text-[11px] font-bold uppercase tracking-wider">Status:</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-xs font-medium text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
            >
              {BILLS_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status === "all" ? "All Status" : status === "issued" ? "Issued" : "Cancelled"}
                </option>
              ))}
            </select>
          </div>

          <button
            onClick={handleRefreshSync}
            disabled={isRefreshingServer}
            className="flex items-center gap-1.5 rounded-[8px] border border-[var(--color-border)] px-2.5 py-1 text-xs text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text)] cursor-pointer disabled:opacity-50"
            title="Refresh & Pull from Server"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshingServer ? "animate-spin text-emerald-500" : ""}`} />
            <span>Sync</span>
          </button>
        </div>
      </div>

      {/* A register the store refused to answer says so, instead of showing what this till kept. */}
      {loadError && (
        <div className="flex items-center justify-between rounded-[10px] border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-800 dark:text-rose-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-rose-500 shrink-0" />
            <span>
              <strong>Could not read the register from the store.</strong> {loadError}. No bills are listed until the store answers.
            </span>
          </div>
          <button
            onClick={() => loadInvoices(currentPage)}
            className="text-[11px] font-bold underline hover:no-underline ml-2 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Diagnostics & Store Identification Bar */}
      {(() => {
        const counterState = counterSessionService.state();
        const displayStore = activeStore || storeRegistryService.getActiveStore();
        const displayStoreName = displayStore?.alias || displayStore?.name || "This counter's store";
        const displayStoreCode = displayStore?.code || (displayStore?.id ? `STORE-${String(displayStore.id).padStart(2, "0")}` : "—");
        const displayStoreId = displayStore?.id || counterState.storeId || "—";
        const displayCounter = displayStore?.counter_code || counterState.counterCode || "C01";

        return (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3 py-1.5 text-[11px] text-[var(--color-text-muted)] shadow-2xs">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-semibold text-[var(--color-text)] flex items-center gap-1.5">
                <span>🏪 Store:</span>
                <strong className="font-mono">{displayStoreName}</strong>
                <span className="text-[10px] px-1.5 py-0.2 rounded bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text)] font-mono font-bold">
                  {displayStoreCode}
                </span>
                <span className="text-[10px] font-mono text-[var(--color-text-muted)]">
                  (Store ID: {displayStoreId})
                </span>
              </span>
              <span>•</span>
              <span>Counter: <strong className="font-mono text-[var(--color-text)]">{displayCounter}</strong></span>
            </div>

            <div className="flex items-center gap-2">
              {serverTotalCount !== null && (
                <span className="font-mono text-[11px]">
                  Showing <strong>{invoices.length}</strong> of <strong>{serverTotalCount}</strong> matching bills ({serverTotalStoreInvoices ?? serverTotalCount} in store)
                </span>
              )}
              {serverTotalCount !== null && serverTotalCount !== invoices.length && !loading && (
                <span className="text-[10px] font-bold text-amber-600 bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800">
                  Filtered / Paged View
                </span>
              )}
              <button
                onClick={() => loadInvoices(currentPage)}
                title="Reload live from server"
                className="flex items-center gap-1 px-2.5 py-1 rounded bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] border border-[var(--color-border)] text-[11px] font-semibold text-[var(--color-text)] cursor-pointer transition-colors"
              >
                <RefreshCw className="h-3 w-3" />
                <span>Reload</span>
              </button>
            </div>
          </div>
        );
      })()}

      {/* Invoices List Table */}
      <div className="flex-1 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-2xs overflow-hidden flex flex-col">
        <div className="overflow-y-auto flex-1">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[var(--color-surface-subtle)] text-[var(--color-text-muted)] border-b border-[var(--color-border)] z-10">
              <tr>
                <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">Invoice No</th>
                <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">Date & Time</th>
                <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">Customer</th>
                <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">Mobile</th>
                <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] text-right">Net Amount</th>
                <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">Tender</th>
                <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] text-center">Status</th>
                <th className="px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] text-center">Action</th>
              </tr>
            </thead>
            <tbody ref={tableRef} className="divide-y divide-[var(--color-border-subtle)]">
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-[var(--color-text-muted)]">
                    <RefreshCw className="mx-auto h-6 w-6 animate-spin text-[var(--color-accent)] mb-2" />
                    <span>Loading invoices from server...</span>
                  </td>
                </tr>
              ) : invoices.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center">
                    <div className="max-w-md mx-auto p-4 flex flex-col items-center">
                      <Receipt className="h-10 w-10 text-[var(--color-text-faint)] mb-3" />
                      <h4 className="text-sm font-bold text-[var(--color-text)]">No invoices found matching criteria</h4>

                      {loadError ? (
                        <p className="text-xs text-[var(--color-danger-text)] bg-[var(--color-danger-bg)]/40 border border-[var(--color-danger-border)] p-2.5 rounded-lg mt-2 mb-3">
                          The store could not be reached, so this register is empty. It is not showing bills from this machine.
                        </p>
                      ) : (
                        <p className="text-xs text-[var(--color-text-muted)] mt-1.5 mb-3">
                          No bills found for Period: <strong>{dateRange}</strong>, Payment: <strong>{paymentModeFilter}</strong>, Status: <strong>{statusFilter}</strong>.
                        </p>
                      )}

                      <div className="flex flex-wrap gap-2 justify-center">
                        {dateRange !== "all" && (
                          <button
                            type="button"
                            onClick={() => setDateRange("all")}
                            className="px-3 py-1.5 text-xs font-semibold rounded-btn bg-[var(--color-accent)] text-white hover:opacity-90 transition-opacity cursor-pointer"
                          >
                            View All Time
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setDateRange("all");
                            setPaymentModeFilter("all");
                            setStatusFilter("all");
                            setSearchQuery("");
                            loadInvoices(1);
                          }}
                          className="px-3 py-1.5 text-xs font-semibold rounded-btn bg-[var(--color-surface-subtle)] border border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                        >
                          Reset All Filters
                        </button>
                        <button
                          type="button"
                          onClick={() => loadInvoices(1)}
                          className="px-3 py-1.5 text-xs font-semibold rounded-btn bg-[var(--color-surface-subtle)] border border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors flex items-center gap-1.5 cursor-pointer"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>Reload From Server</span>
                        </button>
                      </div>
                    </div>
                  </td>
                </tr>
              ) : (
                invoices.map((inv, idx) => {
                  const isHighlighted = idx === selectedIndex;
                  const isCancelled = inv.status === "cancelled";
                  return (
                    <tr
                      key={inv.id}
                      onClick={() => {
                        setSelectedIndex(idx);
                        openDetailModal(inv);
                      }}
                      className={`cursor-pointer transition-colors ${
                        isHighlighted
                          ? "bg-[var(--color-accent-soft)] ring-1 ring-inset ring-[var(--color-accent)] font-medium text-[var(--color-text)]"
                          : "hover:bg-[var(--color-surface-hover)] text-[var(--color-text)]"
                      } ${isCancelled ? "opacity-75 bg-[var(--color-danger-bg)]/20" : ""}`}
                    >
                      <td className="px-4 py-2.5 font-mono font-bold text-slate-900">
                        <div className="flex items-center gap-1.5">
                          <span className={isCancelled ? "line-through text-red-500" : "text-blue-700"}>
                            {inv.invoice_number}
                          </span>
                          {inv.module_key === "quotation" ? (
                            <span className="rounded bg-amber-100 px-1.5 py-0.2 text-[9px] font-bold text-amber-800 uppercase border border-amber-200">
                              Quote
                            </span>
                          ) : null}
                          {inv.is_revised ? (
                            <span className="rounded bg-purple-100 px-1.5 py-0.2 text-[9px] font-bold text-purple-700 uppercase">
                              Revised
                            </span>
                          ) : null}
                          {inv.inter_store_status ? (
                            <span
                              data-testid="inter-store-badge"
                              title={`Sent to ${inv.inter_store_to_store || "a linked store"} — ${inv.inter_store_status}`}
                              className="rounded bg-sky-100 px-1.5 py-0.2 text-[9px] font-bold text-sky-800 uppercase border border-sky-200"
                            >
                              Sent{inv.inter_store_to_store ? ` · ${inv.inter_store_to_store}` : ""}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">
                        <span>{formatDisplayDate(inv)}</span>
                        {formatDisplayTime(inv) ? (
                          <span className="ml-1 text-[10px] text-slate-400 font-mono">
                            {formatDisplayTime(inv)}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-2.5 font-semibold text-slate-800">
                        {inv.customer_name || "Walk-in Customer"}
                      </td>
                      <td className="px-4 py-2.5 text-slate-500 font-mono">
                        {inv.customer_phone || "-"}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900">
                        <span className={isCancelled ? "line-through text-red-400" : ""}>
                          ₹ {Number(inv.grand_total || 0).toFixed(2)}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                          {inv.payment_mode || "Cash"}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        {inv.module_key === "quotation" ? (
                          inv.status === "converted" ? (
                            <span className="rounded-full bg-[var(--color-accent-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-accent)] border border-[var(--color-accent-soft)]">
                              Converted
                            </span>
                          ) : inv.status === "cancelled" ? (
                            <span className="rounded-full bg-[var(--color-danger-bg)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-danger-text)] border border-[var(--color-danger-border)]">
                              Cancelled
                            </span>
                          ) : (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 border border-amber-200">
                              Open Quote
                            </span>
                          )
                        ) : isCancelled ? (
                          <span className="rounded-full bg-[var(--color-danger-bg)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-danger-text)] border border-[var(--color-danger-border)]">
                            Cancelled
                          </span>
                        ) : (
                          <span className="rounded-full bg-[var(--color-success-bg)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-success-text)] border border-[var(--color-success-border)]">
                            Issued
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        <div className="flex items-center justify-center gap-1.5">
                          {inv.module_key === "quotation" && inv.status !== "converted" && inv.status !== "cancelled" ? (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                navigate(`/pos?convertQuotation=${inv.id}`);
                              }}
                              className="rounded-[8px] bg-[var(--color-accent)] border border-[var(--color-accent)] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[var(--color-accent-hover)] transition-colors cursor-pointer"
                              title="Load this quotation into POS and convert to a bill"
                            >
                              Convert
                            </button>
                          ) : null}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              openDetailModal(inv);
                            }}
                            className="rounded-[8px] bg-[var(--color-surface-subtle)] border border-[var(--color-border)] px-2.5 py-1 text-[11px] font-semibold text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-accent)] transition-colors cursor-pointer"
                          >
                            View / Actions
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Footer shortcuts & Pagination Bar */}
        <div className="flex flex-wrap items-center justify-between border-t border-[var(--color-border)] bg-[var(--color-canvas)] px-4 py-2 text-[11px] text-[var(--color-text-muted)] font-medium gap-2">
          <div className="flex items-center gap-4">
            <span><kbd className="rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 shadow-2xs font-mono">↑/↓</kbd> Select Invoice</span>
            <span><kbd className="rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 shadow-2xs font-mono">Enter</kbd> Open Details</span>
            <span><kbd className="rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 shadow-2xs font-mono">Esc</kbd> Return to POS</span>
          </div>

          <div className="flex items-center gap-3">
            <span>Total Shown: <strong className="font-mono text-[var(--color-text)]">{invoices.length}</strong></span>
            {totalPages > 1 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={currentPage <= 1 || loading}
                  onClick={() => loadInvoices(currentPage - 1)}
                  className="px-2 py-0.5 rounded border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] disabled:opacity-40 cursor-pointer"
                >
                  Prev
                </button>
                <span className="font-mono font-medium">Page {currentPage} of {totalPages}</span>
                <button
                  type="button"
                  disabled={currentPage >= totalPages || loading}
                  onClick={() => loadInvoices(currentPage + 1)}
                  className="px-2 py-0.5 rounded border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Invoice Detail Modal */}
      <ModalLayer
        isOpen={isDetailModalOpen && Boolean(selectedInvoice)}
        onClose={() => setIsDetailModalOpen(false)}
        ariaLabel="Invoice details"
        className="fixed inset-0 flex items-center justify-center bg-black/40 p-4 font-sans"
      >
        {selectedInvoice && (
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-modal overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-surface)] px-5 py-3">
              <div className="flex items-center gap-3">
                <Receipt className="h-5 w-5 text-[var(--color-accent)]" />
                <div>
                  <h3 className="text-sm font-bold text-[var(--color-text)] flex items-center gap-2">
                    <span className="font-mono">
                      {selectedInvoice.module_key === "quotation" ? "Quotation" : "Tax Invoice"}: {selectedInvoice.invoice_number}
                    </span>
                    {selectedInvoice.status === "cancelled" ? (
                      <span className="rounded-full bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-danger-text)]">
                        Cancelled
                      </span>
                    ) : selectedInvoice.module_key === "quotation" ? (
                      selectedInvoice.status === "converted" ? (
                        <span className="rounded-full bg-[var(--color-accent-soft)] border border-[var(--color-accent-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-accent)]">
                          Converted to Bill
                        </span>
                      ) : (
                        <span className="rounded-full bg-amber-100 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                          Open Quote
                        </span>
                      )
                    ) : (
                      <span className="rounded-full bg-[var(--color-accent-soft)] border border-[var(--color-accent-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-accent)]">
                        Issued
                      </span>
                    )}
                    {selectedInvoice.is_revised ? (
                      <span className="rounded-full bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-warning-text)]">
                        Revised Bill
                      </span>
                    ) : null}
                  </h3>
                  <p className="text-[11px] text-[var(--color-text-muted)] font-mono">
                    Billed on {formatDisplayDate(selectedInvoice)} • {selectedInvoice.user_counter || "Counter 01"}
                  </p>
                </div>
              </div>

              <button
                onClick={() => setIsDetailModalOpen(false)}
                className="rounded-[6px] p-1.5 text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text)] cursor-pointer"
              >
                <XCircle className="h-5 w-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              {/* Customer & Bill Meta */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-canvas)] p-3">
                <div>
                  <span className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Customer Name</span>
                  <p className="font-bold text-[var(--color-text)] mt-0.5">{selectedInvoice.customer_name || "Walk-in Customer"}</p>
                </div>
                <div>
                  <span className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Mobile Number</span>
                  <p className="font-mono font-medium text-[var(--color-text)] mt-0.5">{selectedInvoice.customer_phone || "Not specified"}</p>
                </div>
                <div>
                  <span className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Payment Mode</span>
                  <p className="font-semibold text-[var(--color-accent)] mt-0.5">{selectedInvoice.payment_mode || "Cash"}</p>
                </div>
                <div>
                  <span className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">GSTIN / Place of Supply</span>
                  <p className="font-mono text-[var(--color-text-muted)] mt-0.5">
                    {selectedInvoice.customer_gstin || "Unregistered"} ({selectedInvoice.place_of_supply || stateLabel(companySettingsService.getSettings().state_code)})
                  </p>
                </div>
              </div>

              {selectedInvoice.status === "cancelled" && (
                <div className="rounded-[10px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 text-[var(--color-danger-text)]">
                  <span className="font-bold uppercase tracking-wider text-[10px]">Cancellation Reason:</span>
                  <p className="font-medium text-xs mt-0.5">{selectedInvoice.cancel_reason || "No reason specified"}</p>
                </div>
              )}

              {/* Items Table */}
              <div className="rounded-[10px] border border-[var(--color-border)] overflow-hidden">
                <table className="w-full text-left">
                  <thead className="bg-[var(--color-canvas)] text-[var(--color-text-muted)] border-b border-[var(--color-border)] uppercase tracking-wider text-[11px] font-bold">
                    <tr>
                      <th className="px-3 py-2">Item & Description</th>
                      <th className="px-3 py-2">Batch</th>
                      <th className="px-3 py-2">Expiry</th>
                      <th className="px-3 py-2 text-right">Qty</th>
                      <th className="px-3 py-2 text-right">Unit Rate</th>
                      <th className="px-3 py-2 text-right">GST %</th>
                      <th className="px-3 py-2 text-right">Total (₹)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border)]">
                    {selectedInvoiceItems.map((item, idx) => (
                      <tr key={item.id || idx} className="hover:bg-[var(--color-surface-hover)]">
                        <td className="px-3 py-2 font-bold text-[var(--color-text)]">{item.product_name}</td>
                        <td className="px-3 py-2 font-mono text-[var(--color-text-muted)]">{item.batch_no}</td>
                        <td className="px-3 py-2 font-mono text-[var(--color-text-muted)]">{formatExpiryDisplay(item.expiry_date)}</td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                          {item.qty} {item.loose_qty ? `+ ${item.loose_qty}L` : ""}
                          {(item.free_qty || item.free_loose_qty) ? (
                            <span className="ml-1 text-[10px] text-[var(--color-text-muted)]">
                              (+{item.free_qty || 0}P{item.free_loose_qty ? `+${item.free_loose_qty}L` : ""} free)
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">₹ {item.unit_price.toFixed(2)}</td>
                        <td className="px-3 py-2 text-right font-mono">{item.gst_percent}%</td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-[var(--color-text)] tabular-nums">
                          ₹ {item.total_amount.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Totals Breakdown */}
              <div className="flex justify-end">
                <div className="w-64 space-y-1 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-canvas)] p-3 text-xs">
                  <div className="flex justify-between text-[var(--color-text-muted)]">
                    <span>Taxable Subtotal:</span>
                    <span className="font-mono tabular-nums text-[var(--color-text)]">
                      ₹ {Number(selectedInvoice.taxable_subtotal ?? selectedInvoice.subtotal ?? 0).toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[var(--color-text-muted)]">
                    <span>GST Tax Total:</span>
                    <span className="font-mono tabular-nums text-[var(--color-text)]">₹ {selectedInvoice.tax_total.toFixed(2)}</span>
                  </div>
                  {selectedInvoice.round_off !== 0 && (
                    <div className="flex justify-between text-[var(--color-text-muted)]">
                      <span>Round-Off:</span>
                      <span className="font-mono tabular-nums">
                        {selectedInvoice.round_off > 0 ? "+" : ""}
                        {selectedInvoice.round_off.toFixed(2)}
                      </span>
                    </div>
                  )}
                  <div className="border-t border-[var(--color-border)] pt-1 flex justify-between font-bold text-sm text-[var(--color-text)]">
                    <span>Grand Total:</span>
                    <span className="font-mono text-[var(--color-accent)] tabular-nums">₹ {Number(selectedInvoice.grand_total || 0).toFixed(2)}</span>
                  </div>
                </div>
              </div>

              {/* Payment Tenders & Receipts Breakdown */}
              <div className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1.5 font-bold text-[var(--color-text)] text-xs uppercase tracking-wider">
                    <CreditCard className="h-4 w-4 text-[var(--color-accent)]" />
                    <span>Payment Tenders & Receipts ({selectedInvoice.payments?.length || 0})</span>
                  </div>
                  {(() => {
                    const totalPaid = sumCollectedTenders(selectedInvoice);
                    const balDue = Math.max(0, Math.round((selectedInvoice.grand_total - totalPaid + Number.EPSILON) * 100) / 100);
                    if (selectedInvoice.module_key !== "quotation" && selectedInvoice.status !== "cancelled" && balDue > 0) {
                      return (
                        <button
                          type="button"
                          onClick={handleOpenReceivePayment}
                          className="flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] cursor-pointer transition-colors shadow-xs"
                        >
                          <PlusCircle className="h-3.5 w-3.5" />
                          <span>Receive Payment (₹{balDue.toFixed(2)} due)</span>
                        </button>
                      );
                    }
                    return null;
                  })()}
                </div>

                <div className="overflow-hidden rounded border border-[var(--color-border)]">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-[var(--color-canvas)] text-[var(--color-text-muted)] border-b border-[var(--color-border)] uppercase tracking-wider font-bold">
                      <tr>
                        <th className="px-3 py-1.5">Mode</th>
                        <th className="px-3 py-1.5 text-right">Amount</th>
                        <th className="px-3 py-1.5">Reference / Txn ID</th>
                        <th className="px-3 py-1.5">Status</th>
                        <th className="px-3 py-1.5">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border)]">
                      {selectedInvoice.payments && selectedInvoice.payments.length > 0 ? (
                        selectedInvoice.payments.map((p, idx) => {
                          let extra: any = {};
                          try {
                            extra = typeof p.extra_fields === "string" ? JSON.parse(p.extra_fields) : p.extra_fields || {};
                          } catch {
                            // ignore
                          }
                          return (
                            <tr key={p.id || idx} className="hover:bg-[var(--color-surface-hover)]">
                              <td className="px-3 py-1.5 font-bold text-[var(--color-text)]">{p.payment_mode}</td>
                              <td className="px-3 py-1.5 text-right font-mono font-bold tabular-nums text-[var(--color-text)]">
                                ₹ {p.amount.toFixed(2)}
                              </td>
                              <td className="px-3 py-1.5 font-mono text-[var(--color-text-muted)]">
                                {p.reference_no || "—"}
                              </td>
                              <td className="px-3 py-1.5">
                                <span
                                  className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                                    p.status === "refunded"
                                      ? "bg-rose-100 text-rose-800"
                                      : p.status === "pending_clearance"
                                      ? "bg-amber-100 text-amber-800"
                                      : "bg-emerald-100 text-emerald-800"
                                  }`}
                                >
                                  {p.status || "received"}
                                </span>
                              </td>
                              <td className="px-3 py-1.5 text-[var(--color-text-muted)]">
                                {extra.bank_name ? `Bank: ${extra.bank_name} ` : ""}
                                {extra.card_last_four ? `Card: •••• ${extra.card_last_four} ` : ""}
                                {extra.card_network ? `(${extra.card_network}) ` : ""}
                                {extra.payer_vpa ? `VPA: ${extra.payer_vpa} ` : ""}
                                {p.notes ? `Note: ${p.notes}` : ""}
                                {!extra.bank_name && !extra.card_last_four && !extra.payer_vpa && !p.notes && "—"}
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        <tr>
                          <td className="px-3 py-1.5 font-bold text-[var(--color-text)]">{selectedInvoice.payment_mode || "Cash"}</td>
                          <td className="px-3 py-1.5 text-right font-mono font-bold tabular-nums text-[var(--color-text)]">
                            ₹ {(Number(selectedInvoice.paid_amount) || 0).toFixed(2)}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-[var(--color-text-muted)]">—</td>
                          <td className="px-3 py-1.5">
                            {(() => {
                              const status = selectedInvoice.payment_status || "paid";
                              const style =
                                status === "unpaid"
                                  ? "bg-rose-100 text-rose-800"
                                  : status === "partially_paid"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-emerald-100 text-emerald-800";
                              const label =
                                status === "unpaid" ? "unpaid" : status === "partially_paid" ? "partial" : "received";
                              return (
                                <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${style}`}>
                                  {label}
                                </span>
                              );
                            })()}
                          </td>
                          <td className="px-3 py-1.5 text-[var(--color-text-muted)]">No tender records synced</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Statutory compliance references (IRN / e-way bill) */}
              {hasComplianceData(selectedInvoice) && (
                <div className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-1.5 font-bold text-[var(--color-text)] text-xs uppercase tracking-wider">
                      <CheckCircle className="h-4 w-4 text-[var(--color-accent)]" />
                      <span>Statutory References</span>
                    </div>
                    <span className="text-[10px] text-[var(--color-text-muted)]">
                      Central compliance registry
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px]">
                    <div className="rounded border border-[var(--color-border)] bg-[var(--color-canvas)] p-2.5 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-[var(--color-text)] uppercase tracking-wider text-[10px]">
                          E-Invoice (IRN)
                        </span>
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${complianceStatusClass(
                            selectedInvoice.irn_status_effective || selectedInvoice.irn_status || (selectedInvoice.irn_applicable ? "pending" : "not_applicable")
                          )}`}
                        >
                          {(selectedInvoice.irn_status_effective || selectedInvoice.irn_status || (selectedInvoice.irn_applicable ? "pending" : "not_applicable")).replace(/_/g, " ")}
                        </span>
                      </div>
                      {selectedInvoice.irn ? (
                        <>
                          <p className="font-mono break-all text-[var(--color-text)]">{selectedInvoice.irn}</p>
                          <p className="text-[var(--color-text-muted)]">
                            Ack No: <span className="font-mono">{selectedInvoice.irn_ack_no || "—"}</span>
                            {" · "}Ack Date:{" "}
                            <span className="font-mono">{formatComplianceDate(selectedInvoice.irn_ack_date)}</span>
                          </p>
                          {selectedInvoice.irn_cancel_reason && (
                            <p className="text-[var(--color-danger-text)]">
                              Cancelled: {selectedInvoice.irn_cancel_reason}
                            </p>
                          )}
                        </>
                      ) : (
                        <p className="text-[var(--color-text-muted)]">
                          {selectedInvoice.irn_applicable
                            ? "IRN not recorded yet — generate it on the government portal and record it in the admin panel."
                            : "Not applicable for this invoice."}
                        </p>
                      )}
                    </div>
                    <div className="rounded border border-[var(--color-border)] bg-[var(--color-canvas)] p-2.5 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-[var(--color-text)] uppercase tracking-wider text-[10px]">
                          E-Way Bill
                        </span>
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${complianceStatusClass(
                            selectedInvoice.ewb_status_effective || selectedInvoice.ewb_status || (selectedInvoice.ewb_applicable ? "pending" : "not_applicable")
                          )}`}
                        >
                          {(selectedInvoice.ewb_status_effective || selectedInvoice.ewb_status || (selectedInvoice.ewb_applicable ? "pending" : "not_applicable")).replace(/_/g, " ")}
                        </span>
                      </div>
                      {selectedInvoice.ewb_number ? (
                        <>
                          <p className="font-mono font-bold text-[var(--color-text)]">{selectedInvoice.ewb_number}</p>
                          <p className="text-[var(--color-text-muted)]">
                            Generated: <span className="font-mono">{formatComplianceDate(selectedInvoice.ewb_date)}</span>
                            {" · "}Valid Until:{" "}
                            <span className="font-mono">{formatComplianceDate(selectedInvoice.ewb_valid_until)}</span>
                          </p>
                        </>
                      ) : (
                        <p className="text-[var(--color-text-muted)]">
                          {selectedInvoice.ewb_applicable
                            ? "E-way bill not recorded yet."
                            : "Not applicable for this invoice."}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Audit History Log */}
              {selectedInvoiceAudit.length > 0 && (
                <div className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
                  <h4 className="font-bold text-[var(--color-text)] text-xs mb-2 uppercase tracking-wider">Audit & Revision Trail</h4>
                  <div className="space-y-1.5">
                    {selectedInvoiceAudit.map((entry, idx) => (
                      <div key={idx} className="flex items-start gap-2 text-[11px] text-[var(--color-text-muted)]">
                        <span className="rounded-full bg-[var(--color-canvas)] border border-[var(--color-border)] px-2 py-0.5 font-bold uppercase text-[9px] text-[var(--color-text)]">
                          {entry.action}
                        </span>
                        <span className="font-semibold text-[var(--color-text)]">{entry.user}</span>
                        <span className="font-mono text-[var(--color-text-muted)]">
                          ({new Date(entry.timestamp).toLocaleString()})
                        </span>
                        <span>— {entry.diffSummary || entry.reason}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Modal Actions Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-5 py-3">
              {/* Reprints */}
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleReprint()}
                  className="flex items-center gap-1.5 rounded-[10px] bg-[var(--color-accent)] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[var(--color-accent-hover)] cursor-pointer transition-colors shadow-xs"
                  title="Print Bill Preview"
                >
                  <Printer className="h-3.5 w-3.5" />
                  <span>Print</span>
                </button>
                <button
                  onClick={handleSavePdf}
                  className="flex items-center gap-1 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer transition-colors"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Save PDF</span>
                </button>
                <button
                  onClick={handleWhatsAppShare}
                  className="flex items-center gap-1 rounded-[10px] bg-[var(--color-accent-soft)] px-2.5 py-1.5 text-xs font-semibold text-[var(--color-accent)] hover:bg-[var(--color-border)] cursor-pointer transition-colors"
                  title="Send via WhatsApp — customer or any other number"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  <span>WhatsApp</span>
                </button>
              </div>

              {/* Privileged / Modification Operations */}
              <div className="flex items-center gap-2">
                <button
                  onClick={handleDuplicateAsNewBill}
                  className="flex items-center gap-1 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer transition-colors"
                  title="Load into POS cart as a new bill"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>Duplicate as New</span>
                </button>

                {selectedInvoice.module_key === "quotation" ? (
                  selectedInvoice.status !== "converted" && selectedInvoice.status !== "cancelled" ? (
                    <button
                      onClick={() => {
                        setIsDetailModalOpen(false);
                        navigate(`/pos?convertQuotation=${selectedInvoice.id}`);
                      }}
                      className="flex items-center gap-1 rounded-[10px] bg-[var(--color-accent)] border border-[var(--color-accent)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--color-accent-hover)] cursor-pointer transition-colors"
                      title="Load into POS cart and convert this quotation into a tax invoice"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      <span>Convert to Bill</span>
                    </button>
                  ) : null
                ) : selectedInvoice.status !== "cancelled" ? (
                  <>
                    {selectedInvoice.inter_store_status ? (
                      <span
                        data-testid="inter-store-sent-note"
                        className="rounded-[10px] border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-800"
                      >
                        Sent to {selectedInvoice.inter_store_to_store || "linked store"} · {selectedInvoice.inter_store_status.replace(/_/g, " ")}
                      </span>
                    ) : null}
                    <button
                      onClick={() => void handleOpenSendToStore()}
                      disabled={isLoadingSendTargets || !counterSessionService.allowsInterStore("send")}
                      className="flex items-center gap-1 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer transition-colors disabled:opacity-50"
                      title={`Send this bill to a linked buyer store (${shortcutLabel("sendToStore", "bills")})`}
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>{isLoadingSendTargets ? "Loading stores..." : "Send to Store"}</span>
                    </button>
                    <button
                      onClick={() => {
                        setIsDetailModalOpen(false);
                        navigate(`/returns/sales?invoiceId=${selectedInvoice.id}`);
                      }}
                      className="flex items-center gap-1 rounded-[10px] bg-[var(--color-surface)] border border-[var(--color-warning-border)] px-3 py-1.5 text-xs font-semibold text-[var(--color-warning-text)] hover:bg-[var(--color-warning-bg)] cursor-pointer transition-colors"
                      title="Issue credit note / process customer return"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Return / Credit Note</span>
                    </button>
                    <button
                      onClick={() => openApprovalDialog("edit")}
                      className="flex items-center gap-1 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer transition-colors"
                    >
                      <Edit className="h-3.5 w-3.5" />
                      <span>Edit Bill</span>
                    </button>
                    <button
                      onClick={() => openApprovalDialog("cancel")}
                      className="flex items-center gap-1 rounded-[10px] bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] px-3 py-1.5 text-xs font-semibold text-[var(--color-danger-text)] hover:bg-red-700 hover:text-white cursor-pointer transition-colors"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      <span>Cancel Bill</span>
                    </button>
                  </>
                ) : null}
              </div>
            </div>
          </div>
        )}
      </ModalLayer>

      {/* Manager / one-time PIN approval for edit and cancellation */}
      <InvoiceApprovalDialog
        isOpen={isApprovalModalOpen}
        action={approvalAction}
        invoice={selectedInvoice}
        onClose={() => setIsApprovalModalOpen(false)}
        onApproved={handleApproved}
      />

      {/* Receive Payment Modal */}
      <ModalLayer
        isOpen={isReceivePaymentModalOpen && Boolean(selectedInvoice)}
        onClose={() => setIsReceivePaymentModalOpen(false)}
        ariaLabel="Receive payment"
        className="fixed inset-0 flex items-center justify-center bg-black/50 p-4 font-sans animate-in fade-in duration-100"
      >
        {selectedInvoice && (
          <div className="w-full max-w-md rounded-[14px] bg-[var(--color-surface)] shadow-modal overflow-hidden border border-[var(--color-border)]">
            <div className="flex items-center justify-between border-b border-[var(--color-border)] px-5 py-3.5 bg-[var(--color-canvas)]">
              <div>
                <h3 className="text-sm font-bold text-[var(--color-text)] flex items-center gap-1.5">
                  <CreditCard className="h-4 w-4 text-emerald-600" />
                  <span>Receive Payment - #{selectedInvoice.invoice_number}</span>
                </h3>
                <p className="text-[11px] text-[var(--color-text-muted)]">
                  Customer: {selectedInvoice.customer_name || "Walk-in Customer"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsReceivePaymentModalOpen(false)}
                className="text-[var(--color-text-muted)] hover:text-[var(--color-text)] p-1 rounded-btn hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
              >
                <XCircle className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              <div>
                <label className="text-[11px] font-semibold text-[var(--color-text-muted)] block mb-1">
                  Payment Mode
                </label>
                <select
                  value={receiptMode}
                  onChange={(e) => setReceiptMode(e.target.value)}
                  className="w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs font-semibold text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
                >
                  {["Cash", "UPI", "Card", "Bank Transfer", "Cheque"].map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[11px] font-semibold text-[var(--color-text-muted)] block mb-1">
                  Receipt Amount (₹)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={receiptAmount === 0 ? "" : receiptAmount}
                  onChange={(e) => setReceiptAmount(parseFloat(e.target.value) || 0)}
                  className="w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-sm font-mono font-bold text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
                  placeholder="0.00"
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold text-[var(--color-text-muted)] block mb-1">
                  Transaction ID / Reference (Optional)
                </label>
                <input
                  type="text"
                  value={receiptReference}
                  onChange={(e) => setReceiptReference(e.target.value)}
                  placeholder="e.g. UTR / Approval code / Cheque No."
                  className="w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold text-[var(--color-text-muted)] block mb-1">
                  Receipt Note
                </label>
                <input
                  type="text"
                  value={receiptNotes}
                  onChange={(e) => setReceiptNotes(e.target.value)}
                  placeholder="Optional memo"
                  className="w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
                />
              </div>
            </div>

            <div className="border-t border-[var(--color-border)] bg-[var(--color-canvas)] px-5 py-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsReceivePaymentModalOpen(false)}
                className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-1.5 text-xs font-semibold text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSubmittingReceipt || receiptAmount <= 0}
                onClick={handleRecordReceipt}
                className="flex items-center gap-1.5 rounded-[8px] bg-emerald-600 px-4 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{isSubmittingReceipt ? "Recording..." : "Record Payment Receipt"}</span>
              </button>
            </div>
          </div>
        )}
      </ModalLayer>

      {/* Send to Store confirm dialog (inter-store trading) */}
      <ModalLayer
        isOpen={isSendDialogOpen && Boolean(selectedInvoice)}
        onClose={() => {
          if (!isSendingToStore) setIsSendDialogOpen(false);
        }}
        ariaLabel="Send to store"
        className="fixed inset-0 flex items-center justify-center bg-black/50 p-4 font-sans"
      >
        {selectedInvoice && (
          <div
            className="w-full max-w-md rounded-[14px] bg-[var(--color-surface)] shadow-modal overflow-hidden border border-[var(--color-border)]"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isSendingToStore) {
                e.preventDefault();
                void handleConfirmSendToStore();
              }
            }}
          >
            <div className="flex items-center justify-between border-b border-[var(--color-border)] px-5 py-3.5 bg-[var(--color-canvas)]">
              <div>
                <h3 className="text-sm font-bold text-[var(--color-text)] flex items-center gap-1.5">
                  <Send className="h-4 w-4 text-[var(--color-accent)]" />
                  <span>Send to Store - #{selectedInvoice.invoice_number}</span>
                </h3>
                <p className="text-[11px] text-[var(--color-text-muted)]">
                  The buyer store converts this bill into a purchase. A bill can be sent only once.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsSendDialogOpen(false)}
                disabled={isSendingToStore}
                className="text-[var(--color-text-muted)] hover:text-[var(--color-text)] p-1 rounded-btn hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer disabled:opacity-50"
              >
                <XCircle className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              <div className="flex items-center justify-between rounded-[10px] border border-[var(--color-border)] bg-[var(--color-canvas)] px-3 py-2.5">
                <div>
                  <span className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Invoice</span>
                  <p className="font-mono font-bold text-[var(--color-text)] mt-0.5">{selectedInvoice.invoice_number}</p>
                </div>
                <div className="text-right">
                  <span className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Grand Total</span>
                  <p className="font-mono font-bold text-[var(--color-accent)] tabular-nums mt-0.5">
                    ₹ {Number(selectedInvoice.grand_total || 0).toFixed(2)}
                  </p>
                </div>
              </div>

              {sendTargets.length > 1 ? (
                <div>
                  <label className="text-[11px] font-semibold text-[var(--color-text-muted)] block mb-1">
                    Buyer Store
                  </label>
                  <select
                    value={sendTargetId ?? ""}
                    onChange={(e) => setSendTargetId(Number(e.target.value))}
                    className="w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs font-semibold text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none"
                  >
                    {sendTargets.map((link) => (
                      <option key={link.id} value={link.counterpart.store_id}>
                        {link.counterpart.name}
                        {link.counterpart.gstin ? ` (${link.counterpart.gstin})` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {(() => {
                const target = sendTargets.find((t) => t.counterpart.store_id === sendTargetId);
                if (!target) return null;
                return (
                  <div className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5">
                    <span className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Sending To</span>
                    <p className="font-bold text-[var(--color-text)] mt-0.5">{target.counterpart.name}</p>
                    <p className="font-mono text-[11px] text-[var(--color-text-muted)] mt-0.5">
                      GSTIN: {target.counterpart.gstin || "Unregistered"}
                    </p>
                  </div>
                );
              })()}
            </div>

            <div className="border-t border-[var(--color-border)] bg-[var(--color-canvas)] px-5 py-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsSendDialogOpen(false)}
                disabled={isSendingToStore}
                className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-1.5 text-xs font-semibold text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSendingToStore || sendTargetId === null}
                onClick={() => void handleConfirmSendToStore()}
                className="flex items-center gap-1.5 rounded-[8px] bg-[var(--color-accent)] px-4 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-[var(--color-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                title={`Confirm send (Enter)`}
              >
                <Send className="h-3.5 w-3.5" />
                <span>{isSendingToStore ? "Sending..." : "Send Bill"}</span>
              </button>
            </div>
          </div>
        )}
      </ModalLayer>

      {/* Print Preview Modal */}
      {previewModalState.isOpen && previewModalState.data && (
        <PrintPreviewModal
          isOpen={previewModalState.isOpen}
          onClose={() => setPreviewModalState({ isOpen: false, data: null })}
          docType="tax_invoice"
          title={previewModalState.title || "Print Preview - Tax Invoice"}
          data={previewModalState.data}
          initialFormat={previewModalState.initialFormat}
          customerPhone={selectedInvoice?.customer_phone}
        />
      )}

      <WhatsAppDispatchDialog
        isOpen={isWhatsAppDialogOpen}
        invoiceNumber={selectedInvoice?.invoice_number}
        customerPhone={selectedInvoice?.customer_phone}
        onClose={() => setIsWhatsAppDialogOpen(false)}
        onSend={sendWhatsAppTo}
      />
    </div>
  );
};
