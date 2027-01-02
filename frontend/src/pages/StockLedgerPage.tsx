import React, { useState, useEffect } from "react";
import { formatINR } from "../components/ui/format";
import { useNavigate } from "react-router-dom";
import {
  Package,
  Plus,
  ArrowRightLeft,
  AlertTriangle,
  RotateCcw,
  CheckCircle,
  AlertCircle,
  X,
  FileCheck,
  Calendar,
} from "lucide-react";
import {
  inventoryService,
  type PhysicalReconciliationLine,
  type InterStoreTransferInput,
} from "../lib/stock/inventoryService";
import { productsStore, formatExpiryDisplay, isBatchExpired, type ProductBatch, type ProductItem } from "../lib/masters/productsStore";
import { listStockLedger } from "../lib/data/serverStock";
import { useModalEscape } from "../lib/ui/modalEscapeManager";
import { BatchCombobox } from "../components/BatchCombobox";
import { StockAdjustmentDocumentModal } from "../components/StockAdjustmentDocumentModal";
import { shortcutDispatcher } from "../lib/keyboard/shortcutDispatcher";
import { shortcutLabel } from "../lib/keyboard/centralKeyMap";
import type { StockAdjustmentPostResult } from "../lib/stock/stockAdjustmentService";
import { formatStock } from "../lib/units/formatStock";

export const StockLedgerPage: React.FC = () => {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<"ledger" | "adjustments" | "expiry" | "low_stock" | "negative_stock">(() =>
    new URLSearchParams(window.location.search).get("tab") === "expiry" ? "expiry" : "ledger"
  );
  const [transactions, setTransactions] = useState<any[]>([]);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [nearExpiryBatches, setNearExpiryBatches] = useState<ProductBatch[]>([]);
  const [lowStockProducts, setLowStockProducts] = useState<ProductItem[]>([]);
  const [negativeStockBatches, setNegativeStockBatches] = useState<ProductBatch[]>([]);
  const [allBatches, setAllBatches] = useState<ProductBatch[]>([]);
  const [productsMap, setProductsMap] = useState<Record<string, ProductItem>>({});
  const [notification, setNotification] = useState<{ message: string; type: "success" | "error" } | null>(null);

  // Modals State
  const [isAdjustmentModalOpen, setIsAdjustmentModalOpen] = useState(false);
  const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
  useModalEscape(isTransferModalOpen, () => setIsTransferModalOpen(false));

  // Transfer Form State
  const [trDestStore, setTrDestStore] = useState("Branch Store 02");
  const [trBatchId, setTrBatchId] = useState("");
  const [trQty, setTrQty] = useState<number>(1);

  // Selected Batch References
  const selectedTrBatch = allBatches.find((b) => b.id === trBatchId);
  const selectedTrProduct = selectedTrBatch ? productsMap[selectedTrBatch.product_id] : null;

  useEffect(() => {
    loadData();
  }, []);

  // Stock-scope chord: Alt+A opens the multi-line adjustment document.
  useEffect(() => {
    return shortcutDispatcher.register({
      id: "stock-ledger",
      scope: "stock",
      isActive: () => !isAdjustmentModalOpen && !isTransferModalOpen,
      handlers: {
        newStockAdjustment: () => {
          setIsAdjustmentModalOpen(true);
          return true;
        },
      },
    });
  }, [isAdjustmentModalOpen, isTransferModalOpen]);

  const loadData = async () => {
    // T3.5: the movement book is the store's; a read it refuses says so.
    try {
      const entries = await listStockLedger();
      setTransactions(entries);
      setLedgerError(null);
    } catch (err) {
      setTransactions([]);
      setLedgerError(err instanceof Error ? err.message : "The store did not answer.");
    }

    const prods = await productsStore.getAllProducts();
    const pMap: Record<string, ProductItem> = {};
    for (const p of prods) {
      pMap[p.id] = p;
    }
    setProductsMap(pMap);

    const batches = await productsStore.getAllBatches();
    setAllBatches(batches);

    const near = await inventoryService.getBatchesNearExpiry(60);
    setNearExpiryBatches(near);

    const low = await inventoryService.getLowStockProducts();
    setLowStockProducts(low);

    const neg = await inventoryService.getNegativeStockBatches();
    setNegativeStockBatches(neg);
  };

  const showNotification = (message: string, type: "success" | "error" = "success") => {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), 6000);
  };

  const handleAdjustmentPosted = (result: StockAdjustmentPostResult) => {
    showNotification(
      result.status === "pending_approval"
        ? "Adjustment submitted for manager approval."
        : `Stock adjustment posted with ${result.lines_posted} ledger line${result.lines_posted === 1 ? "" : "s"}.`
    );
    setIsAdjustmentModalOpen(false);
    loadData();
  };

  const handleDispatchTransfer = async () => {
    if (!trBatchId) {
      showNotification("Please select a batch to transfer", "error");
      return;
    }

    const batch = allBatches.find((b) => b.id === trBatchId);
    if (!batch) return;

    try {
      const transferNo = `TR-${Date.now().toString().slice(-6)}`;
      const res = await inventoryService.dispatchInterStoreTransfer({
        transfer_no: transferNo,
        source_store_id: "store_main",
        destination_store_id: trDestStore,
        product_id: batch.product_id,
        batch_id: trBatchId,
        transfer_qty: trQty,
      });

      if (res.success) {
        showNotification(`Dispatched stock transfer ${transferNo}!`);
        setIsTransferModalOpen(false);
        setTrBatchId("");
        setTrQty(1);
        loadData();
      }
    } catch (err) {
      showNotification(err instanceof Error ? err.message : "Error dispatching transfer", "error");
    }
  };

  return (
    <div className="space-y-4 font-sans">
      {/* Toast Notification */}
      {notification && (
        <div
          className={`fixed bottom-32 right-4 z-50 flex items-center gap-2 rounded px-4 py-3 text-xs font-semibold shadow-dialog transition-colors ${
            notification.type === "success"
              ? "bg-accent-soft text-accent border border-accent"
              : "bg-danger-bg text-danger border border-danger-line"
          }`}
        >
          {notification.type === "success" ? <CheckCircle className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
          <span>{notification.message}</span>
        </div>
      )}

      {/* Header Actions */}
      <div className="page-bar flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-ink ">Stock & Inventory Ledger</h2>
          <p className="text-xs text-ink-2 mt-0.5">
            Double-entry stock movements, write-off adjustments, inter-store transfers, and FEFO expiry tracking.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setIsAdjustmentModalOpen(true)}
            title={shortcutLabel("newStockAdjustment", "stock")}
            className="flex items-center gap-2 rounded border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink shadow-xs hover:bg-canvas transition-colors"
          >
            <RotateCcw className="h-4 w-4 text-warn" />
            <span>Stock Adjustment</span>
            <kbd className="rounded border border-line bg-canvas px-1 text-xs font-semibold text-ink-2">
              {shortcutLabel("newStockAdjustment", "stock")}
            </kbd>
          </button>
          <button
            onClick={() => navigate("/stock/transfers")}
            className="flex items-center gap-2 rounded bg-accent px-3.5 py-2 text-xs font-medium text-accent-ink shadow-xs hover:bg-accent-hover transition-colors"
          >
            <ArrowRightLeft className="h-4 w-4" />
            <span>Inter-Store Transfers</span>
          </button>
        </div>
      </div>

      {/* A book the store refused to answer says so, instead of claiming nothing moved. */}
      {ledgerError && (
        <div className="flex items-center justify-between rounded border border-danger-line bg-danger-bg px-4 py-2.5 text-xs text-danger">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-danger shrink-0" />
            <span>
              <strong>Could not read the stock ledger from the store.</strong> {ledgerError}. No movements are listed until the store answers.
            </span>
          </div>
          <button
            onClick={() => loadData()}
            className="text-xs font-semibold underline hover:no-underline ml-2 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Tab Navigation */}
      <div className="flex border-b border-line gap-2">
        <button
          onClick={() => setActiveTab("ledger")}
          className={`border-b-2 px-4 py-2 text-xs font-semibold transition-colors ${
            activeTab === "ledger"
              ? "border-accent text-accent"
              : "border-transparent text-ink-2 hover:text-ink"
          }`}
        >
          Audit Ledger ({transactions.length})
        </button>
        <button
          onClick={() => setActiveTab("expiry")}
          className={`flex items-center gap-1.5 border-b-2 px-4 py-2 text-xs font-semibold transition-colors ${
            activeTab === "expiry"
              ? "border-warn-line text-warn"
              : "border-transparent text-ink-2 hover:text-ink"
          }`}
        >
          <Calendar className="h-3.5 w-3.5" />
          <span>Near Expiry ({nearExpiryBatches.length})</span>
        </button>
        <button
          onClick={() => setActiveTab("low_stock")}
          className={`flex items-center gap-1.5 border-b-2 px-4 py-2 text-xs font-semibold transition-colors ${
            activeTab === "low_stock"
              ? "border-danger text-danger"
              : "border-transparent text-ink-2 hover:text-ink"
          }`}
        >
          <AlertTriangle className="h-3.5 w-3.5" />
          <span>Low Stock Alerts ({lowStockProducts.length})</span>
        </button>
        <button
          onClick={() => setActiveTab("negative_stock")}
          className={`flex items-center gap-1.5 border-b-2 px-4 py-2 text-xs font-semibold transition-colors ${
            activeTab === "negative_stock"
              ? "border-warn-line text-warn"
              : "border-transparent text-ink-2 hover:text-ink"
          }`}
        >
          <span className="inline-block w-2 h-2 rounded-full bg-warn-bg" />
          <span>Negative Stock ({negativeStockBatches.length})</span>
        </button>
      </div>

      {/* Tab 1: Double-Entry Transactions Audit Ledger */}
      {activeTab === "ledger" && (
        <div className="rounded border border-line bg-surface shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="app-sheet w-full text-left text-xs">
              <thead className="bg-canvas border-b border-line text-xs font-semibold text-ink-2">
                <tr>
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3">Event Type</th>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3">Reference</th>
                  <th className="px-4 py-3 text-right">Delta Units</th>
                  <th className="px-4 py-3 text-right">Balance After</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {transactions.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-ink-2">
                      <Package className="mx-auto h-8 w-8 text-ink-3 mb-1" />
                      <p className="font-medium">
                        {ledgerError ? "The ledger is not listed until the store answers." : "No stock transactions recorded yet"}
                      </p>
                    </td>
                  </tr>
                ) : (
                  transactions.map((tx) => (
                    <tr key={tx.id} className="hover:bg-canvas transition-colors">
                      <td className="px-4 py-3 text-ink-2 font-mono text-xs tabular-nums">
                        {new Date(tx.created_at || Date.now()).toLocaleTimeString()}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                            tx.qty_delta >= 0
                              ? "bg-accent-soft text-accent"
                              : "bg-danger-bg text-danger"
                          }`}
                        >
                          {tx.event_type}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-ink">{tx.product_name || "-"}</div>
                      </td>
                      <td className="px-4 py-3 text-ink font-medium">{/* A transfer's reference_id is its document number; other ids are row keys. */}
                        {tx.reference_number || (tx.reference_type === "STOCK_TRANSFER" && tx.reference_id) || tx.reference_type || "-"}</td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                        <span className={tx.qty_delta >= 0 ? "text-accent" : "text-danger"}>
                          {tx.qty_delta >= 0 ? `+${tx.qty_delta}` : tx.qty_delta}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-ink-2 tabular-nums">
                        {Number(tx.balance_after ?? 0)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: Near Expiry Batches */}
      {activeTab === "expiry" && (
        <div className="rounded border border-line bg-surface shadow-xs overflow-hidden">
          <table className="app-sheet w-full text-left text-xs">
            <thead className="bg-canvas border-b border-line text-xs font-semibold text-ink-2">
              <tr>
                <th className="px-4 py-3">Product Name</th>
                <th className="px-4 py-3">Batch No</th>
                <th className="px-4 py-3">Expiry Date</th>
                <th className="px-4 py-3 text-right">Available Stock</th>
                <th className="px-4 py-3 text-right">MRP (₹)</th>
                <th className="px-4 py-3 text-center">Urgency</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {nearExpiryBatches.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-ink-2">
                    <CheckCircle className="mx-auto h-8 w-8 text-accent mb-1" />
                    <p className="font-medium">No batches expiring within 60 days</p>
                  </td>
                </tr>
              ) : (
                nearExpiryBatches.map((b) => (
                  <tr key={b.id} className="hover:bg-warn-bg transition-colors bg-warn-bg">
                    <td className="px-4 py-3 font-semibold text-ink">
                      {productsMap[b.product_id]?.name || "Unknown Product"}
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-ink tabular-nums">{b.batch_no}</td>
                    <td className="px-4 py-3 font-mono font-semibold text-warn tabular-nums">
                      {formatExpiryDisplay(b.expiry_date)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-ink tabular-nums">{formatStock(b.stock_qty, b.units_per_pack || productsMap[b.product_id]?.units_per_pack)}</td>
                    <td className="px-4 py-3 text-right font-mono text-ink tabular-nums">{formatINR(Number(b.mrp || 0))}</td>
                    <td className="px-4 py-3 text-center">
                      {isBatchExpired(b.expiry_date) ? (
                        <span className="rounded-full bg-danger-bg px-2.5 py-0.5 text-xs font-semibold text-danger">
                          EXPIRED
                        </span>
                      ) : (
                        <span className="rounded-full bg-warn-bg px-2.5 py-0.5 text-xs font-semibold text-warn">
                          EXPIRING SOON
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 3: Low Stock Reorder Alerts */}
      {activeTab === "low_stock" && (
        <div className="rounded border border-line bg-surface shadow-xs overflow-hidden">
          <table className="app-sheet w-full text-left text-xs">
            <thead className="bg-canvas border-b border-line text-xs font-semibold text-ink-2">
              <tr>
                <th className="px-4 py-3">Product Name</th>
                <th className="px-4 py-3">Barcode</th>
                <th className="px-4 py-3 text-right">Current Stock</th>
                <th className="px-4 py-3 text-right">Reorder Level</th>
                <th className="px-4 py-3 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {lowStockProducts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-ink-2">
                    <CheckCircle className="mx-auto h-8 w-8 text-accent mb-1" />
                    <p className="font-medium">All items are sufficiently stocked</p>
                  </td>
                </tr>
              ) : (
                lowStockProducts.map((p) => (
                  <tr key={p.id} className="hover:bg-warn-bg transition-colors bg-warn-bg">
                    <td className="px-4 py-3 font-semibold text-ink">{p.name}</td>
                    <td className="px-4 py-3 font-mono text-ink-2 tabular-nums">{p.barcode}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-warn tabular-nums">{formatStock(p.current_stock, p.units_per_pack)}</td>
                    <td className="px-4 py-3 text-right font-mono text-ink tabular-nums">{p.reorder_level}</td>
                    <td className="px-4 py-3 text-center">
                      <span className="rounded-full bg-warn-bg px-2.5 py-0.5 text-xs font-semibold text-warn">
                        REORDER
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 4: Negative Stock (Shortages / Oversold Batches) */}
      {activeTab === "negative_stock" && (
        <div className="rounded border border-line bg-surface shadow-xs overflow-hidden">
          <table className="app-sheet w-full text-left text-xs">
            <thead className="bg-canvas border-b border-line text-xs font-semibold text-ink-2">
              <tr>
                <th className="px-4 py-3">Product Name</th>
                <th className="px-4 py-3">Batch No</th>
                <th className="px-4 py-3">Expiry Date</th>
                <th className="px-4 py-3 text-right">Stock on Hand</th>
                <th className="px-4 py-3 text-right">Deficit (Shortage)</th>
                <th className="px-4 py-3 text-right">Selling Rate (₹)</th>
                <th className="px-4 py-3 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {negativeStockBatches.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-ink-2">
                    <CheckCircle className="mx-auto h-8 w-8 text-accent mb-1" />
                    <p className="font-medium">No negative stock batches found</p>
                    <p className="text-xs text-ink-2 mt-0.5">All batches have non-negative balances on hand</p>
                  </td>
                </tr>
              ) : (
                negativeStockBatches.map((b) => (
                  <tr key={b.id} className="hover:bg-danger-bg transition-colors bg-danger-bg">
                    <td className="px-4 py-3 font-semibold text-ink">
                      {productsMap[b.product_id]?.name || "Unknown Product"}
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-ink tabular-nums">{b.batch_no}</td>
                    <td className="px-4 py-3 font-mono text-ink-2 tabular-nums">
                      {formatExpiryDisplay(b.expiry_date)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-danger tabular-nums">{formatStock(b.stock_qty, b.units_per_pack || productsMap[b.product_id]?.units_per_pack)}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-danger tabular-nums">
                      {formatStock(Math.abs(b.stock_qty || 0), b.units_per_pack || productsMap[b.product_id]?.units_per_pack)} short
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-ink tabular-nums">
                      {formatINR(Number(b.selling_rate || b.mrp || 0))}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span className="rounded-full bg-danger-bg border border-danger-line px-2.5 py-0.5 text-xs font-semibold text-danger">
                        OVERSOLD
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      <StockAdjustmentDocumentModal
        isOpen={isAdjustmentModalOpen}
        batches={allBatches}
        products={productsMap}
        onClose={() => setIsAdjustmentModalOpen(false)}
        onPosted={handleAdjustmentPosted}
      />

      {/* Inter-Store Transfer Modal */}
      {isTransferModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
          <div className="w-full max-w-md rounded bg-surface shadow-dialog overflow-hidden border border-line">
            <div className="flex items-center justify-between border-b border-line px-5 py-3.5 bg-canvas">
              <h3 className="text-sm font-semibold text-ink">Dispatch Inter-Store Transfer</h3>
              <button onClick={() => setIsTransferModalOpen(false)} className="text-ink-2 hover:text-ink">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-3">
              <div>
                <label className="text-xs font-medium text-ink block mb-1">Destination Branch Store *</label>
                <input
                  type="text"
                  value={trDestStore}
                  onChange={(e) => setTrDestStore(e.target.value)}
                  className="w-full rounded border border-line bg-surface px-2.5 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>

              <div>
                <label className="text-xs font-medium text-ink block mb-1">Batch to Transfer *</label>
                <BatchCombobox
                  value={trBatchId}
                  onChange={(bId) => setTrBatchId(bId)}
                  batches={allBatches}
                  products={productsMap}
                  filterInStockOnly={true}
                  placeholder="Search product or batch to transfer..."
                />
              </div>

              {selectedTrBatch && (
                <div className="rounded border border-line bg-canvas p-3 text-xs space-y-1.5 duration-150">
                  <div className="flex items-center justify-between">
                    <span className="text-ink-2">Product:</span>
                    <span className="font-semibold text-ink truncate max-w-[220px]">
                      {selectedTrProduct?.name || "Unknown Product"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-ink-2">Batch / Expiry:</span>
                    <span className="font-mono text-ink">
                      {selectedTrBatch.batch_no} • Exp: {formatExpiryDisplay(selectedTrBatch.expiry_date)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-ink-2">Available to Transfer:</span>
                    <span className="font-mono font-semibold text-accent">
                      {formatStock(selectedTrBatch.stock_qty, selectedTrBatch.units_per_pack || selectedTrProduct?.units_per_pack)}
                    </span>
                  </div>
                </div>
              )}

              <div>
                <label className="text-xs font-medium text-ink block mb-1">Transfer Quantity *</label>
                <input
                  type="number"
                  value={trQty}
                  onChange={(e) => setTrQty(Number(e.target.value) || 1)}
                  className="w-full rounded border border-line bg-surface px-2.5 py-2 text-xs text-ink focus:border-accent focus:outline-none font-mono font-semibold tabular-nums"
                />
              </div>
            </div>

            <div className="border-t border-line bg-canvas px-5 py-3.5 flex justify-end gap-2">
              <button
                onClick={() => setIsTransferModalOpen(false)}
                className="rounded border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink hover:bg-canvas transition-colors"
              >
                Cancel
              </button>
              <button data-enter-primary
                onClick={handleDispatchTransfer}
                className="rounded bg-accent px-4 py-2 text-xs font-semibold text-accent-ink shadow-xs hover:bg-accent-hover transition-opacity"
              >
                Dispatch Transfer
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
