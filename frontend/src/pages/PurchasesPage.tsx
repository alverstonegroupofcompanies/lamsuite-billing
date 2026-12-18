import React, { useState, useEffect } from "react";
import { SummaryStrip } from "../components/ui/SummaryStrip";
import { formatINR } from "../components/ui/format";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Truck,
  Plus,
  FileSpreadsheet,
  Trash2,
  CheckCircle,
  AlertCircle,
  X,
  FileText,
  RotateCcw,
  ArrowUpFromLine,
  Search,
  SlidersHorizontal,
  Calendar,
  Building2,
  CreditCard,
  Barcode,
  Layers,
  ShoppingBag,
  TrendingUp,
  Receipt,
  Download,
  Eye,
  RefreshCw,
  Upload,
} from "lucide-react";
import {
  purchaseService,
  type PurchaseDocumentRecord,
  type PurchaseLineItemInput,
} from "../lib/purchases/purchaseService";
import {
  supplierLedgerService,
  type SupplierMaster,
  type SupplierAgeingSummary,
  type SupplierLedgerEntry,
} from "../lib/purchases/supplierLedgerService";
import {
  purchaseOrderService,
  type PurchaseOrderRecord,
} from "../lib/purchases/purchaseOrderService";
import { PurchaseEntryForm } from "../components/purchases/PurchaseEntryForm";
import { TabBar, tabPanelProps } from "../components/ui/TabBar";
import { PurchaseDetailsDrawer } from "../components/purchases/PurchaseDetailsDrawer";
import { ImportWizardModal } from "../lib/data-exchange/ui/ImportWizardModal";
import { PurchaseOrderModal } from "../components/purchases/PurchaseOrderModal";
import { SupplierPaymentModal } from "../components/purchases/SupplierPaymentModal";
import { SupplierQuickAddModal } from "../components/purchases/SupplierQuickAddModal";
import { shortcutDispatcher } from "../lib/keyboard/shortcutDispatcher";

type ActiveTab = "bills" | "orders" | "ledger" | "reports";

export const PurchasesPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [activeTab, setActiveTab] = useState<ActiveTab>("bills");

  // Inward Bills State
  const [purchasesList, setPurchasesList] = useState<PurchaseDocumentRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedSupplierFilter, setSelectedSupplierFilter] = useState("all");
  const [paymentStatusFilter, setPaymentStatusFilter] = useState("all");
  const [dateFilterPreset, setDateFilterPreset] = useState<"all" | "today" | "week" | "month">("all");

  // Detail Drawer & Entry Form
  const [isEntryFormOpen, setIsEntryFormOpen] = useState(false);
  const [editingPurchaseId, setEditingPurchaseId] = useState<string | null>(null);
  const [selectedPurchaseId, setSelectedPurchaseId] = useState<string | null>(null);
  const [poToConvert, setPoToConvert] = useState<any | null>(null);
  // IST-009: the sent invoice this bill converts. Read from the router handoff or the URL, so a
  // reload of the entry screen still knows which document it was opened for.
  const [interStoreDocumentId, setInterStoreDocumentId] = useState<number | null>(null);

  // Purchase Orders State
  const [ordersList, setOrdersList] = useState<PurchaseOrderRecord[]>([]);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [isPoModalOpen, setIsPoModalOpen] = useState(false);
  const [poModalMode, setPoModalMode] = useState<"po" | "pr">("po");

  // Supplier Ledger & Ageing State
  const [suppliers, setSuppliers] = useState<SupplierMaster[]>([]);
  const [selectedLedgerSupplierId, setSelectedLedgerSupplierId] = useState<string>("");
  const [supplierStatement, setSupplierStatement] = useState<{
    supplier: SupplierMaster | null;
    entries: SupplierLedgerEntry[];
    summary: { openingBalance: number; totalPurchases: number; totalPayments: number; totalReturns: number; closingBalance: number };
  } | null>(null);
  const [ageingList, setAgeingList] = useState<SupplierAgeingSummary[]>([]);
  // A supplier book the store refused, stated instead of an empty picker over a blank statement.
  const [suppliersError, setSuppliersError] = useState<string | null>(null);
  const [ageingError, setAgeingError] = useState<string | null>(null);
  const [statementError, setStatementError] = useState<string | null>(null);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [isQuickAddSupplierOpen, setIsQuickAddSupplierOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);

  // Feedback Notification
  const [notification, setNotification] = useState<{ message: string; type: "success" | "error" } | null>(null);

  // A register the store refused to answer, stated until the next read works.
  const [listError, setListError] = useState<string | null>(null);

  useEffect(() => {
    const fromState = (location.state as { interStoreDocumentId?: number } | null)?.interStoreDocumentId;
    const fromUrl = Number(new URLSearchParams(location.search).get("inter_store"));
    const id = Number(fromState) || (Number.isFinite(fromUrl) && fromUrl > 0 ? fromUrl : 0);
    if (!id) return;
    setInterStoreDocumentId(id);
    setEditingPurchaseId(null);
    setPoToConvert(null);
    setIsEntryFormOpen(true);
    // The handoff is spent: leave the id in the URL only until the form has it.
    navigate("/purchases", { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  useEffect(() => {
    loadAllData();
  }, []);

  useEffect(() => {
    if (selectedLedgerSupplierId) {
      loadStatement(selectedLedgerSupplierId);
    }
  }, [selectedLedgerSupplierId]);

  // The button advertises F2, so the list has to answer it before the global shell claims the key
  // (KB-01). While a child owns the screen the same chord belongs to that child.
  useEffect(() => {
    const uninstall = shortcutDispatcher.install();
    const unregister = shortcutDispatcher.register({
      id: "purchases-list",
      scope: "purchase",
      priority: 50,
      isActive: () =>
        !isEntryFormOpen &&
        !selectedPurchaseId &&
        !isPoModalOpen &&
        !isPaymentModalOpen &&
        !isQuickAddSupplierOpen &&
        !isImportModalOpen,
      handlers: {
        newPurchase: () => {
          setPoToConvert(null);
          setEditingPurchaseId(null);
          setIsEntryFormOpen(true);
          return true;
        },
      },
    });
    return () => {
      unregister();
      uninstall();
    };
  }, [
    isEntryFormOpen,
    selectedPurchaseId,
    isPoModalOpen,
    isPaymentModalOpen,
    isQuickAddSupplierOpen,
    isImportModalOpen,
  ]);

  const loadAllData = async () => {
    // The inward register is the store's book (ONL-001). A store that will not answer is a failed
    // read the cashier is told about — never this machine's own copy quietly left on the screen,
    // which is how two counters used to end up with different bills in front of them.
    try {
      setPurchasesList(await purchaseService.getAllPurchaseDocuments());
      setListError(null);
    } catch (err) {
      setPurchasesList([]);
      setListError(err instanceof Error ? err.message : "The store did not answer");
    }

    // The supplier book is the store's party directory. An empty picker would send the cashier to
    // quick-add a supplier the store already has, so a refusal is said and the picker stays empty on
    // purpose, under the sentence that explains it.
    try {
      const sups = await supplierLedgerService.getAllSuppliers();
      setSuppliers(sups);
      setSuppliersError(null);
      if (sups.length > 0 && !selectedLedgerSupplierId) {
        setSelectedLedgerSupplierId(sups[0].id);
      }
    } catch (err) {
      setSuppliers([]);
      setSuppliersError(err instanceof Error ? err.message : "The store did not answer");
    }

    // The order book is the store's too — a store that will not answer is shown as a failed read,
    // never as the machine's own copy of orders nobody else can see.
    try {
      setOrdersList(await purchaseOrderService.getAllOrders());
      setOrdersError(null);
    } catch (err) {
      setOrdersList([]);
      setOrdersError(err instanceof Error ? err.message : "The store did not answer");
    }

    // The payables ageing is worked out of the store's inward register; a register it will not show
    // is not a shop that owes nobody.
    try {
      setAgeingList(await supplierLedgerService.getSupplierAgeingAnalysis());
      setAgeingError(null);
    } catch (err) {
      setAgeingList([]);
      setAgeingError(err instanceof Error ? err.message : "The store did not answer");
    }
  };

  const loadStatement = async (supId: string) => {
    try {
      setSupplierStatement(await supplierLedgerService.getSupplierStatement(supId));
      setStatementError(null);
    } catch (err) {
      setSupplierStatement(null);
      setStatementError(err instanceof Error ? err.message : "The store did not answer");
    }
  };

  const showNotification = (message: string, type: "success" | "error" = "success") => {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), 3000);
  };

  // Convert PO to Inward Bill
  const handleConvertPO = (po: PurchaseOrderRecord) => {
    const lines: PurchaseLineItemInput[] = po.items
      .filter((it) => (it.ordered_qty || 0) > (it.received_qty || 0))
      .map((it) => ({
        product_id: it.product_id,
        product_name: it.product_name,
        hsn_code: it.hsn_code,
        batch_no: "",
        expiry_date: "",
        pack_qty: Math.max(1, (it.ordered_qty || 0) - (it.received_qty || 0)),
        units_per_pack: 1,
        purchase_rate: it.purchase_rate,
        gst_percent: it.gst_percent,
      }));

    setPoToConvert({
      po_id: po.id,
      supplier_id: po.supplier_id,
      supplier_name: po.supplier_name,
      lines,
    });
    setIsEntryFormOpen(true);
  };

  // Filter Inward Bills
  const filteredPurchases = purchasesList.filter((p) => {
    if (selectedSupplierFilter !== "all" && p.supplier_id !== selectedSupplierFilter) return false;
    const effectivePaymentStatus = p.payment_status || "unpaid";
    if (paymentStatusFilter !== "all" && effectivePaymentStatus !== paymentStatusFilter) return false;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchNo = p.purchase_number?.toLowerCase().includes(q);
      const matchInv = p.supplier_invoice_no?.toLowerCase().includes(q);
      const matchSup = p.supplier_name?.toLowerCase().includes(q);
      if (!matchNo && !matchInv && !matchSup) return false;
    }

    if (dateFilterPreset !== "all") {
      const todayStr = new Date().toISOString().slice(0, 10);
      if (dateFilterPreset === "today" && p.purchase_date !== todayStr) return false;
      if (dateFilterPreset === "week") {
        const d = new Date();
        d.setDate(d.getDate() - 7);
        if (p.purchase_date < d.toISOString().slice(0, 10)) return false;
      }
      if (dateFilterPreset === "month") {
        const d = new Date();
        d.setDate(d.getDate() - 30);
        if (p.purchase_date < d.toISOString().slice(0, 10)) return false;
      }
    }

    return true;
  });

  // Financial KPI Summaries
  const totalPurchasesAmount = purchasesList
    .filter((p) => p.status !== "cancelled")
    .reduce((a, b) => a + (b.grand_total || 0), 0);

  const totalOutstanding = ageingList.reduce((a, b) => a + (b.total_outstanding || 0), 0);

  const totalItc = purchasesList
    .filter((p) => p.status !== "cancelled")
    .reduce((a, b) => a + (b.tax_total || 0), 0);

  return (
    <div className="flex h-full flex-col gap-3 font-sans">
      {/* Toast Notification */}
      {notification && (
        <div
          className={`fixed top-4 right-4 z-50 flex items-center gap-2.5 rounded-xl p-3.5 text-xs font-semibold shadow-2xl transition-colors max-w-lg border ${
            notification.type === "success"
              ? "bg-ink text-accent-ink border-ok"
              : "bg-danger text-accent-ink border-danger"
          }`}
        >
          {notification.type === "success" ? (
            <CheckCircle className="h-4 w-4 text-ok shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 text-accent-ink shrink-0" />
          )}
          <span className="font-medium">{notification.message}</span>
          <button
            onClick={() => setNotification(null)}
            className="text-ink-3 hover:text-accent-ink p-0.5 cursor-pointer ml-auto"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Top Action & Navigation Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-line bg-surface p-3 shadow-2xs">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate("/pos")}
            className="flex items-center gap-1.5 rounded border border-line px-3 py-1.5 text-xs font-semibold text-ink hover:bg-surface-hover cursor-pointer transition-colors"
            title="Return to POS Billing"
          >
            <span>Back to POS</span>
          </button>
          <div className="h-6 w-px bg-line" />
          <div className="flex items-center gap-2.5">
            <div className="rounded bg-accent-soft p-2 text-accent border border-accent-soft">
              <Truck className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-sm font-semibold text-ink flex items-center gap-2">
                <span>Purchase Operations & Inward Stock</span>
              </h1>
              <p className="text-xs text-ink-2">
                Inward bills, batch stocks, supplier double-entry ledger, POs, and ITC tracking.
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setIsImportModalOpen(true)}
            className="flex items-center gap-1.5 rounded border border-line bg-surface px-3.5 py-2 text-xs font-semibold text-ink shadow-2xs hover:bg-surface-hover transition-colors cursor-pointer"
          >
            <Upload className="h-4 w-4 text-accent" />
            <span>Import Invoices (Excel/CSV)</span>
          </button>
          <button
            onClick={() => {
              setPoToConvert(null);
              setIsEntryFormOpen(true);
            }}
            className="flex items-center gap-2 rounded bg-accent px-4 py-2 text-xs font-semibold text-accent-ink shadow-xs hover:bg-accent-hover cursor-pointer transition-colors"
          >
            <Plus className="h-4 w-4" />
            <span>New Inward Bill (F2)</span>
          </button>
        </div>
      </div>

      {/* Key figures — one quiet row, not stat cards. */}
      <SummaryStrip
        ariaLabel="Purchase summary"
        items={[
          {
            id: "total",
            label: "Total Inward Purchases",
            value: formatINR(totalPurchasesAmount),
            hint: `${purchasesList.length} Inward bills recorded`,
          },
          {
            id: "outstanding",
            label: "Outstanding Payables",
            value: formatINR(totalOutstanding),
            hint: `Across ${suppliers.length} active suppliers`,
          },
          { id: "itc", label: "Input Tax Credit (ITC)", value: formatINR(totalItc), hint: "Available for GSTR-3B offset" },
          {
            id: "pos",
            label: "Pending POs",
            value: `${ordersList.filter((o) => o.status === "pending" || o.status === "partially_received").length} Active`,
            hint: "Purchase Orders awaiting inward receipt",
          },
        ]}
      />

      {/* Main Tabs Navigation — the shared tab pattern (Masters, Settings › Billing) */}
      <TabBar
        idPrefix="purchases"
        ariaLabel="Purchase sections"
        activeId={activeTab}
        onChange={setActiveTab}
        className="rounded-t"
        tabs={[
          { id: "bills", label: "Inward Purchase Bills", icon: Receipt, count: purchasesList.length },
          { id: "orders", label: "Purchase Orders & Requests", icon: ShoppingBag, count: ordersList.length },
          { id: "ledger", label: "Supplier Ledger & Ageing", icon: Building2 },
          { id: "reports", label: "Purchase & ITC Reports", icon: FileText },
        ]}
      />

      <div {...tabPanelProps("purchases", activeTab)} className="contents">
      {/* TAB 1: Inward Purchase Bills Table */}
      {activeTab === "bills" && (
        <div className="space-y-3">
          {/* Filters Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-line bg-surface p-3 shadow-2xs text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-ink-2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search Bill #, Supplier, Inv #..."
                  className="w-56 rounded border border-line pl-8 pr-3 py-1.5 text-xs text-ink placeholder:text-ink-2 focus:border-accent focus:outline-none bg-surface"
                />
              </div>

              <select
                value={selectedSupplierFilter}
                onChange={(e) => setSelectedSupplierFilter(e.target.value)}
                className="rounded border border-line px-2.5 py-1.5 text-xs bg-surface text-ink focus:border-accent focus:outline-none"
              >
                <option value="all">All Suppliers</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>

              <select
                value={paymentStatusFilter}
                onChange={(e) => setPaymentStatusFilter(e.target.value)}
                className="rounded border border-line px-2.5 py-1.5 text-xs bg-surface text-ink focus:border-accent focus:outline-none"
              >
                <option value="all">All Payment Statuses</option>
                <option value="paid">Paid</option>
                <option value="partial">Partially Paid</option>
                <option value="unpaid">Unpaid</option>
              </select>
            </div>

            {/* Date Range Chips */}
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold text-ink-2 mr-1">Period:</span>
              {(
                [
                  { id: "today", label: "Today" },
                  { id: "week", label: "Last 7 Days" },
                  { id: "month", label: "This Month" },
                  { id: "all", label: "All Time" },
                ] as const
              ).map((chip) => (
                <button
                  key={chip.id}
                  onClick={() => setDateFilterPreset(chip.id)}
                  className={`rounded px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                    dateFilterPreset === chip.id
                      ? "bg-accent text-accent-ink shadow-2xs"
                      : "bg-canvas text-ink-2 hover:bg-surface-hover border border-line"
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>

          {/* A register the store refused to answer says so, instead of showing an empty book. */}
          {listError && (
            <div className="mb-3 flex items-center justify-between rounded border border-danger-line bg-danger-bg px-4 py-2.5 text-xs text-danger">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 text-danger shrink-0" />
                <span>
                  <strong>Could not read the inward register from the store.</strong> {listError}. No bills are
                  listed until the store answers.
                </span>
              </div>
              <button
                onClick={() => loadAllData()}
                className="text-xs font-semibold underline hover:no-underline ml-2 cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {/* Table */}
          <div className="rounded border border-line bg-surface shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-line bg-canvas text-ink-2 font-semibold text-xs">
                  <tr>
                    <th className="px-4 py-3">Bill Number</th>
                    <th className="px-4 py-3">Supplier Name</th>
                    <th className="px-4 py-3">Supplier Inv #</th>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3 text-right">Taxable</th>
                    <th className="px-4 py-3 text-right">GST Tax</th>
                    <th className="px-4 py-3 text-right">Grand Total</th>
                    <th className="px-4 py-3 text-center">Payment</th>
                    <th className="px-4 py-3 text-center">Status</th>
                    <th className="px-4 py-3 text-center">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {filteredPurchases.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-12 text-center text-ink-2">
                        <Truck className="mx-auto h-8 w-8 text-ink-2 opacity-40 mb-1" />
                        <p className="font-semibold text-xs">No purchase bills match the selected filters</p>
                        {listError ? (
                          <p className="text-xs text-danger mt-1">
                            The store could not be reached, so this register is empty. It is not showing bills from
                            this machine.
                          </p>
                        ) : (
                          <p className="text-xs text-ink-2">Press "New Inward Bill" to record an invoice</p>
                        )}
                      </td>
                    </tr>
                  ) : (
                    filteredPurchases.map((p) => (
                      <tr key={p.id} className="hover:bg-surface-hover transition-colors">
                        <td
                          onClick={() => setSelectedPurchaseId(p.id)}
                          className="px-4 py-3 font-semibold font-mono text-accent cursor-pointer hover:underline"
                        >
                          {p.purchase_number}
                        </td>
                        <td className="px-4 py-3 font-semibold text-ink">{p.supplier_name}</td>
                        <td className="px-4 py-3 font-mono text-ink-2">{p.supplier_invoice_no}</td>
                        <td className="px-4 py-3 text-ink-2 font-mono">{p.purchase_date}</td>
                        <td className="px-4 py-3 text-right font-mono text-ink-2 tabular-nums">{formatINR(Number(p.subtotal || 0))}</td>
                        <td className="px-4 py-3 text-right font-mono text-ink-2 tabular-nums">{formatINR(Number(p.tax_total || 0))}</td>
                        <td className="px-4 py-3 text-right font-semibold font-mono text-ink tabular-nums">
                          {formatINR(Number(p.grand_total || 0))}
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                              (p.payment_status || "unpaid") === "paid"
                                ? "bg-accent-soft text-accent border border-accent-soft"
                                : (p.payment_status || "unpaid") === "partial"
                                ? "bg-warn-bg text-warn border border-warn-line"
                                : "bg-canvas text-ink-2 border border-line"
                            }`}
                          >
                            {(p.payment_status || "unpaid").toUpperCase()}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                              p.status === "received"
                                ? "bg-accent-soft text-accent border border-accent-soft"
                                : "bg-danger-bg text-danger border border-danger-line"
                            }`}
                          >
                            {(p.status || "received").toUpperCase()}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              onClick={() => setSelectedPurchaseId(p.id)}
                              className="p-1 text-ink-2 hover:text-accent rounded hover:bg-accent-soft transition-colors cursor-pointer"
                              title="View full purchase details"
                            >
                              <Eye className="h-4 w-4" />
                            </button>
                            <button
                              onClick={() => {
                                setEditingPurchaseId(p.id);
                                setIsEntryFormOpen(true);
                              }}
                              className="p-1 text-ink-2 hover:text-accent rounded hover:bg-accent-soft transition-colors cursor-pointer"
                              title="Edit / Revise purchase bill"
                            >
                              <SlidersHorizontal className="h-4 w-4" />
                            </button>
                            <button
                              onClick={() => navigate(`/returns/purchases?purchaseId=${p.id}`)}
                              className="p-1 text-warn hover:text-ink rounded hover:bg-warn-bg transition-colors cursor-pointer"
                              title="Return items / Debit Note"
                            >
                              <RotateCcw className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Purchase Orders & Requisitions */}
      {activeTab === "orders" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between rounded border border-line bg-surface p-3 shadow-2xs">
            <div className="text-xs text-ink-2">
              Track purchase requisitions (PR) and purchase orders (PO). Convert directly to inward bills when delivered.
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  setPoModalMode("pr");
                  setIsPoModalOpen(true);
                }}
                className="rounded border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink hover:bg-surface-hover cursor-pointer transition-colors"
              >
                + New Request (PR)
              </button>
              <button
                onClick={() => {
                  setPoModalMode("po");
                  setIsPoModalOpen(true);
                }}
                className="rounded bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink shadow-xs hover:bg-accent-hover cursor-pointer transition-colors"
              >
                + New Purchase Order (PO)
              </button>
            </div>
          </div>

          {/* A book the store refused to answer says so, instead of showing an empty one. */}
          {ordersError && (
            <div className="mb-3 flex items-center justify-between rounded border border-danger-line bg-danger-bg px-4 py-2.5 text-xs text-danger">
              <div className="flex items-center gap-2">
                <ShoppingBag className="h-4 w-4 text-danger shrink-0" />
                <span>
                  <strong>Could not read the order book from the store.</strong> {ordersError}. No orders are
                  listed until the store answers.
                </span>
              </div>
              <button
                onClick={() => loadAllData()}
                className="text-xs font-semibold underline hover:no-underline ml-2 cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          <div className="rounded border border-line bg-surface shadow-2xs overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-canvas text-ink-2 font-semibold text-xs border-b border-line">
                <tr>
                  <th className="px-4 py-3">PO Number</th>
                  <th className="px-4 py-3">Supplier</th>
                  <th className="px-4 py-3">PO Date</th>
                  <th className="px-4 py-3">Expected Date</th>
                  <th className="px-4 py-3 text-center">Items</th>
                  <th className="px-4 py-3 text-right">Est. Total</th>
                  <th className="px-4 py-3 text-center">Status</th>
                  <th className="px-4 py-3 text-center">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {ordersList.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-ink-2">
                      <ShoppingBag className="mx-auto h-8 w-8 text-ink-2 opacity-40 mb-1" />
                      <p className="font-semibold text-xs">
                        {ordersError ? "The order book could not be read" : "No purchase orders created yet"}
                      </p>
                      {ordersError && (
                        <p className="text-xs text-danger mt-1">
                          The store could not be reached, so this book is empty. It is not showing orders from this
                          machine.
                        </p>
                      )}
                    </td>
                  </tr>
                ) : (
                  ordersList.map((po) => (
                    <tr key={po.id} className="hover:bg-surface-hover transition-colors">
                      <td className="px-4 py-3 font-semibold font-mono text-accent">{po.po_number}</td>
                      <td className="px-4 py-3 font-semibold text-ink">{po.supplier_name}</td>
                      <td className="px-4 py-3 text-ink-2 font-mono">{po.po_date}</td>
                      <td className="px-4 py-3 text-ink-2 font-mono">{po.expected_delivery_date || "-"}</td>
                      <td className="px-4 py-3 text-center font-mono">{po.items?.length || 0}</td>
                      <td className="px-4 py-3 text-right font-semibold font-mono text-ink tabular-nums">
                        {formatINR(Number(po.total_amount || 0))}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                            po.status === "completed"
                              ? "bg-accent-soft text-accent border border-accent-soft"
                              : po.status === "partially_received"
                              ? "bg-warn-bg text-warn border border-warn-line"
                              : "bg-canvas text-ink border border-line"
                          }`}
                        >
                          {po.status.toUpperCase()}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center">
                        {po.status !== "completed" && po.status !== "cancelled" ? (
                          <button
                            onClick={() => handleConvertPO(po)}
                            className="rounded bg-accent px-2.5 py-1 text-xs font-semibold text-accent-ink shadow-2xs hover:bg-accent-hover cursor-pointer transition-colors"
                          >
                            Inward Bill
                          </button>
                        ) : (
                          <span className="text-ink-2 text-xs">Fulfilled</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: Supplier Ledger & Ageing */}
      {activeTab === "ledger" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* Supplier Picker & Balance Overview */}
            <div className="rounded border border-line bg-surface p-4 shadow-2xs space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-ink ">Select Supplier</h3>
                <button
                  onClick={() => setIsQuickAddSupplierOpen(true)}
                  className="text-xs font-semibold text-accent hover:underline cursor-pointer"
                >
                  + Add New
                </button>
              </div>

              {suppliersError && (
                <div className="rounded border border-danger-line bg-danger-bg px-3 py-2 text-xs text-danger">
                  <strong>Could not read the supplier book from the store.</strong> {suppliersError}. The picker is
                  empty because the store did not answer, not because the shop has no suppliers.
                  <button
                    onClick={() => loadAllData()}
                    className="ml-2 font-semibold underline hover:no-underline cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}

              <select
                value={selectedLedgerSupplierId}
                onChange={(e) => setSelectedLedgerSupplierId(e.target.value)}
                className="w-full rounded border border-line p-2 text-xs font-medium bg-surface text-ink focus:border-accent focus:outline-none"
              >
                {suppliers.length === 0 && (
                  <option value="">{suppliersError ? "No suppliers read" : "No suppliers on the store"}</option>
                )}
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} (Bal: {formatINR(Number(s.outstanding_balance || 0))})
                  </option>
                ))}
              </select>

              {supplierStatement?.supplier && (
                <div className="rounded bg-canvas p-3 text-xs space-y-2 border border-line">
                  <div className="font-semibold text-ink text-sm">{supplierStatement.supplier.name}</div>
                  {supplierStatement.supplier.phone && <div>Phone: {supplierStatement.supplier.phone}</div>}
                  {supplierStatement.supplier.gstin && <div className="font-mono">GSTIN: {supplierStatement.supplier.gstin}</div>}
                  <div>
                    Credit Period:{" "}
                    {supplierStatement.supplier.credit_period_days === undefined ||
                    supplierStatement.supplier.credit_period_days === null
                      ? "not set on the account"
                      : `${supplierStatement.supplier.credit_period_days} Days`}
                  </div>
                  <div className="border-t border-line pt-2 flex justify-between font-semibold text-sm">
                    <span>Closing Balance:</span>
                    <span className="text-accent font-mono tabular-nums">{formatINR(supplierStatement.summary.closingBalance)}</span>
                  </div>
                </div>
              )}

              <button
                onClick={() => setIsPaymentModalOpen(true)}
                className="w-full flex items-center justify-center gap-2 rounded bg-accent py-2 text-xs font-semibold text-accent-ink shadow-2xs hover:bg-accent-hover cursor-pointer transition-colors"
              >
                <CreditCard className="h-4 w-4" />
                <span>Record Supplier Payment</span>
              </button>
            </div>

            {/* Statement Ledger History */}
            <div className="lg:col-span-2 rounded border border-line bg-surface p-4 shadow-2xs flex flex-col">
              <div className="flex items-center justify-between border-b border-line pb-3 mb-3">
                <h3 className="text-xs font-semibold text-ink ">
                  Ledger Statement Entries
                </h3>
                <span className="text-xs text-ink-2 font-mono">
                  {supplierStatement?.entries.length || 0} Transactions
                </span>
              </div>

              {statementError && (
                <div className="mb-3 flex items-center justify-between rounded border border-danger-line bg-danger-bg px-4 py-2.5 text-xs text-danger">
                  <div className="flex items-center gap-2">
                    <Building2 className="h-4 w-4 text-danger shrink-0" />
                    <span>
                      <strong>Could not read this account from the store.</strong> {statementError}. No statement is
                      shown until the store answers.
                    </span>
                  </div>
                  <button
                    onClick={() => selectedLedgerSupplierId && loadStatement(selectedLedgerSupplierId)}
                    className="text-xs font-semibold underline hover:no-underline ml-2 cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}

              <div className="flex-1 overflow-x-auto max-h-80 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-canvas text-ink-2 font-semibold text-xs border-b border-line sticky top-0">
                    <tr>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Type / Ref</th>
                      <th className="px-3 py-2 text-right">Debit (₹)</th>
                      <th className="px-3 py-2 text-right">Credit (₹)</th>
                      <th className="px-3 py-2 text-right font-semibold">Balance (₹)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {statementError ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-danger">
                          The statement could not be read, so nothing is listed.
                        </td>
                      </tr>
                    ) : !supplierStatement ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-ink-2">
                          Select a supplier to read its statement from the store.
                        </td>
                      </tr>
                    ) : supplierStatement.entries.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-ink-2">
                          No transactions recorded for this supplier
                        </td>
                      </tr>
                    ) : (
                      supplierStatement.entries.map((e, idx) => (
                        <tr key={idx} className="hover:bg-surface-hover transition-colors">
                          <td className="px-3 py-2 text-ink-2 font-mono">{e.entry_date}</td>
                          <td className="px-3 py-2">
                            <span className="font-semibold font-mono text-ink">{e.reference_number}</span>
                            <div className="text-xs text-ink-2">{e.notes}</div>
                          </td>
                          <td className="px-3 py-2 text-right text-accent font-medium font-mono tabular-nums">
                            {e.debit_amount > 0 ? `₹${e.debit_amount.toFixed(2)}` : "-"}
                          </td>
                          <td className="px-3 py-2 text-right text-danger font-medium font-mono tabular-nums">
                            {e.credit_amount > 0 ? `₹${e.credit_amount.toFixed(2)}` : "-"}
                          </td>
                          <td className="px-3 py-2 text-right font-semibold text-ink font-mono tabular-nums">
                            {formatINR(e.running_balance)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Ageing Analysis Table */}
          <div className="rounded border border-line bg-surface p-4 shadow-2xs">
            <h3 className="text-xs font-semibold text-ink mb-3">
              Supplier Payables Ageing Analysis (Days Overdue)
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-canvas text-ink-2 font-semibold text-xs border-b border-line">
                  <tr>
                    <th className="px-3 py-2.5">Supplier Name</th>
                    <th className="px-3 py-2.5 text-center">Credit Days</th>
                    <th className="px-3 py-2.5 text-right">Current</th>
                    <th className="px-3 py-2.5 text-right">1 - 30 Days</th>
                    <th className="px-3 py-2.5 text-right">31 - 60 Days</th>
                    <th className="px-3 py-2.5 text-right">61 - 90 Days</th>
                    <th className="px-3 py-2.5 text-right text-danger font-semibold">90+ Days</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Total Outstanding</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {ageingError && (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-danger">
                        <strong>Could not read the payables from the store.</strong> {ageingError}. An empty list here
                        does not mean nothing is owed.
                        <button
                          onClick={() => loadAllData()}
                          className="ml-2 font-semibold underline hover:no-underline cursor-pointer"
                        >
                          Retry
                        </button>
                      </td>
                    </tr>
                  )}
                  {ageingList.map((a, idx) => (
                    <tr key={idx} className="hover:bg-surface-hover transition-colors">
                      <td className="px-3 py-2 font-semibold text-ink">{a.supplier_name}</td>
                      <td className="px-3 py-2 text-center text-ink-2 font-mono">{a.credit_period_days}d</td>
                      <td className="px-3 py-2 text-right text-ink-2 font-mono tabular-nums">{formatINR(a.current)}</td>
                      <td className="px-3 py-2 text-right text-ink-2 font-mono tabular-nums">{formatINR(a.days_1_30)}</td>
                      <td className="px-3 py-2 text-right text-warn font-medium font-mono tabular-nums">{formatINR(a.days_31_60)}</td>
                      <td className="px-3 py-2 text-right text-warn font-medium font-mono tabular-nums">{formatINR(a.days_61_90)}</td>
                      <td className="px-3 py-2 text-right text-danger font-semibold font-mono tabular-nums">{formatINR(a.days_90_plus)}</td>
                      <td className="px-3 py-2 text-right font-semibold text-ink font-mono tabular-nums">
                        {formatINR(a.total_outstanding)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Reports View */}
      {activeTab === "reports" && (
        <div className="rounded border border-line bg-surface p-5 shadow-2xs space-y-4 text-xs">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <div>
              <h3 className="text-sm font-semibold text-ink">Inward Tax Credit (ITC / GSTR-2) Summary</h3>
              <p className="text-xs text-ink-2">
                Breakdown of Input Tax Credit eligible for GST return filing
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded bg-canvas p-3.5 border border-line">
              <span className="text-xs font-semibold text-ink-2 ">CGST Input Credit</span>
              <div className="text-lg font-semibold font-mono text-ink tabular-nums mt-1">
                {formatINR(purchasesList.reduce((a, b) => a + (b.cgst_total || 0), 0))}
              </div>
            </div>
            <div className="rounded bg-canvas p-3.5 border border-line">
              <span className="text-xs font-semibold text-ink-2 ">SGST Input Credit</span>
              <div className="text-lg font-semibold font-mono text-ink tabular-nums mt-1">
                {formatINR(purchasesList.reduce((a, b) => a + (b.sgst_total || 0), 0))}
              </div>
            </div>
            <div className="rounded bg-canvas p-3.5 border border-line">
              <span className="text-xs font-semibold text-ink-2 ">IGST Input Credit</span>
              <div className="text-lg font-semibold font-mono text-accent tabular-nums mt-1">
                {formatINR(purchasesList.reduce((a, b) => a + (b.igst_total || 0), 0))}
              </div>
            </div>
          </div>
        </div>
      )}
      </div>

      {/* Full Keyboard-first Purchase Entry Form Modal */}
      {isEntryFormOpen && (
        <PurchaseEntryForm
          onClose={() => {
            setIsEntryFormOpen(false);
            setEditingPurchaseId(null);
            setPoToConvert(null);
            setInterStoreDocumentId(null);
            // A bill posted in the form may never pass through the success popup's close
            // (Esc, F6, back, "New bill" then leave), so the register is read again on every exit.
            loadAllData();
          }}
          onSuccess={() => {
            loadAllData();
            showNotification(editingPurchaseId ? "Purchase bill revised successfully!" : "Purchase bill recorded successfully!");
            setEditingPurchaseId(null);
          }}
          initialPoData={poToConvert}
          editPurchaseId={editingPurchaseId}
          interStoreDocumentId={interStoreDocumentId}
          onInterStoreAlreadyPosted={(purchaseId) => {
            // IST-013: one invoice converts once — open the purchase it already became.
            setIsEntryFormOpen(false);
            setInterStoreDocumentId(null);
            setSelectedPurchaseId(String(purchaseId));
            showNotification("This invoice was already booked as a purchase — opened it.");
          }}
        />
      )}

      {/* Purchase Details Drawer */}
      {selectedPurchaseId && (
        <PurchaseDetailsDrawer
          isOpen={Boolean(selectedPurchaseId)}
          onClose={() => setSelectedPurchaseId(null)}
          purchaseId={selectedPurchaseId}
          onPurchaseUpdated={() => loadAllData()}
        />
      )}

      {/* PO Modal */}
      {isPoModalOpen && (
        <PurchaseOrderModal
          isOpen={isPoModalOpen}
          onClose={() => setIsPoModalOpen(false)}
          moduleKey={poModalMode}
          onCreated={() => {
            loadAllData();
            showNotification(`${poModalMode.toUpperCase()} created successfully!`);
          }}
        />
      )}

      {/* Supplier Payment Modal */}
      {isPaymentModalOpen && (
        <SupplierPaymentModal
          isOpen={isPaymentModalOpen}
          onClose={() => setIsPaymentModalOpen(false)}
          defaultSupplierId={selectedLedgerSupplierId}
          onPaymentRecorded={() => {
            loadAllData();
            if (selectedLedgerSupplierId) loadStatement(selectedLedgerSupplierId);
            showNotification("Supplier payment recorded!");
          }}
        />
      )}

      {/* Quick Add Supplier Modal */}
      {isQuickAddSupplierOpen && (
        <SupplierQuickAddModal
          isOpen={isQuickAddSupplierOpen}
          onClose={() => setIsQuickAddSupplierOpen(false)}
          onSupplierCreated={(s) => {
            loadAllData();
            setSelectedLedgerSupplierId(s.id);
            showNotification(`Supplier ${s.name} added!`);
          }}
        />
      )}

      {/* Import Wizard Modal */}
      {isImportModalOpen && (
        <ImportWizardModal
          isOpen={isImportModalOpen}
          initialEntityId="purchases"
          onClose={() => setIsImportModalOpen(false)}
        />
      )}
    </div>
  );
};
