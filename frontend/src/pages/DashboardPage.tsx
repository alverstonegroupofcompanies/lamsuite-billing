import React, { useState, useEffect, useCallback } from "react";
import { SummaryStrip } from "../components/ui/SummaryStrip";
import { Link, useNavigate } from "react-router-dom";
import {
  TrendingUp,
  Receipt,
  AlertTriangle,
  CreditCard,
  PlusCircle,
  PackagePlus,
  RefreshCw,
  FileText,
  Clock,
  CheckCircle,
  DollarSign,
  Building2,
  Calendar,
  Search,
  ArrowDownRight,
  ArrowUpRight,
  ShieldAlert,
  Wifi,
  WifiOff,
  Layers,
  PauseCircle,
} from "lucide-react";
import { dashboardMetricsService, type DashboardMetricsResult } from "../lib/dashboard/dashboardMetricsService";
import { ServerRefusal } from "../lib/data/transport";
import { handleDeviceAuthFailure, isDeviceAuthFailure } from "../lib/auth/deviceAuthFailure";

export const DashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [periodType, setPeriodType] = useState<"today" | "yesterday" | "this_week" | "this_month" | "custom">("today");
  const [customStart, setCustomStart] = useState<string>(dashboardMetricsService.formatLocalDate(new Date()));
  const [customEnd, setCustomEnd] = useState<string>(dashboardMetricsService.formatLocalDate(new Date()));
  const [filterQuery, setFilterQuery] = useState("");

  const [metrics, setMetrics] = useState<DashboardMetricsResult | null>(null);


  const loadData = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const data = await dashboardMetricsService.getDashboardMetrics(periodType, customStart, customEnd);
      setMetrics(data);
    } catch (err) {
      console.error("Failed to load dashboard metrics:", err);
      if (err instanceof ServerRefusal && isDeviceAuthFailure(err.status, err.body)) {
        await handleDeviceAuthFailure({ status: err.status, body: err.body }).catch(() => {});
      }
      setErrorMessage(err instanceof Error ? err.message : "Failed to load database metrics");
    } finally {
      setIsLoading(false);
    }
  }, [periodType, customStart, customEnd]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Format currency helpers
  const formatMoney = (amount: number): string => {
    return `₹ ${amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const formatCompact = (amount: number): string => {
    if (amount >= 100000) {
      return `₹ ${(amount / 100000).toFixed(2)}L`;
    }
    if (amount >= 1000) {
      return `₹ ${(amount / 1000).toFixed(1)}k`;
    }
    return `₹ ${amount.toFixed(0)}`;
  };

  const filteredDocuments = (metrics?.recentDocuments || []).filter((doc) => {
    if (!filterQuery.trim()) return true;
    const q = filterQuery.toLowerCase();
    return (
      doc.documentNumber.toLowerCase().includes(q) ||
      doc.customerName.toLowerCase().includes(q) ||
      doc.paymentMode.toLowerCase().includes(q) ||
      doc.paymentStatus.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-4">
      {/* Top Action & Period Control Ribbon */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-line bg-surface p-4 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-ink">Store Dashboard</h2>
              <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-accent border border-accent-soft">
                Live Store Data
              </span>
            </div>
            <p className="text-xs text-ink-2 mt-0.5">
              Live counter sales, payment tenders, statutory GST, and inventory metrics.
            </p>
          </div>

          {/* Sync Status Badge */}
          {metrics && (
            <div
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium border ${
                metrics.syncStatus.isOnline
                  ? "bg-accent-soft text-accent border-accent-soft"
                  : "bg-warn-bg text-warn border-warn-line"
              }`}
            >
              {metrics.syncStatus.isOnline ? (
                <Wifi className="h-3 w-3 text-accent" />
              ) : (
                <WifiOff className="h-3 w-3 text-warn" />
              )}
              <span className="text-xs font-mono font-medium">{metrics.syncStatus.lastSyncedText}</span>
            </div>
          )}
        </div>

        {/* Period Selector & Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Period Selector */}
          <div className="flex items-center rounded border border-line bg-surface-subtle p-0.5 text-xs font-semibold text-ink-2">
            {(
              [
                { id: "today", label: "Today" },
                { id: "yesterday", label: "Yesterday" },
                { id: "this_week", label: "This Week" },
                { id: "this_month", label: "This Month" },
                { id: "custom", label: "Custom" },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                onClick={() => setPeriodType(p.id)}
                className={`rounded px-2.5 py-1 transition-colors cursor-pointer ${
                  periodType === p.id
                    ? "bg-accent text-accent-ink shadow-xs font-semibold"
                    : "text-ink-2 hover:text-ink"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Custom Date Inputs if Custom is selected */}
          {periodType === "custom" && (
            <div className="flex items-center gap-1.5 text-xs">
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="h-8 rounded border border-line bg-surface px-2 text-xs font-medium text-ink"
              />
              <span className="text-ink-2">to</span>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="h-8 rounded border border-line bg-surface px-2 text-xs font-medium text-ink"
              />
            </div>
          )}

          {/* Refresh Button */}
          <button
            onClick={loadData}
            disabled={isLoading}
            className="flex items-center gap-1.5 rounded border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink hover:bg-surface-hover transition-colors shadow-2xs disabled:opacity-50 cursor-pointer"
            title="Refresh live metrics from SQLite database"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin text-accent" : "text-ink-2"}`} />
            <span>{isLoading ? "Refreshing..." : "Refresh"}</span>
          </button>

          {/* Quick Sale / Purchase Buttons */}
          <Link
            to="/pos"
            className="flex items-center gap-1.5 rounded bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink shadow-xs hover:bg-accent-hover transition-colors"
          >
            <PlusCircle className="h-3.5 w-3.5" />
            <span>New Sale (F1)</span>
          </Link>

          <Link
            to="/purchases"
            className="flex items-center gap-1.5 rounded bg-surface-subtle border border-line px-3.5 py-1.5 text-xs font-semibold text-ink shadow-xs hover:bg-surface-hover transition-colors"
          >
            <PackagePlus className="h-3.5 w-3.5 text-accent" />
            <span>Inward (F2)</span>
          </Link>
        </div>
      </div>

      {/* Error State Banner */}
      {errorMessage && (
        <div className="flex items-center gap-3 rounded-lg border border-danger-line bg-danger-bg p-4 text-xs text-danger">
          <ShieldAlert className="h-5 w-5 shrink-0 text-danger" />
          <div className="flex-1">
            <p className="font-semibold">Database Error Loading Dashboard</p>
            <p>{errorMessage}</p>
          </div>
          <button
            onClick={loadData}
            className="rounded bg-danger px-3 py-1 text-xs font-semibold text-accent-ink hover:bg-danger"
          >
            Retry
          </button>
        </div>
      )}

      {/* Loading Skeletons */}
      {isLoading && !metrics ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded bg-surface-subtle" />
          ))}
        </div>
      ) : (
        /* Key figures as one quiet row (no stat cards on working screens). */
        <SummaryStrip
          ariaLabel="Today's figures"
          items={[
            {
              id: "sales",
              label: `${metrics?.period.label ?? ""} Net Sales`,
              value: formatMoney(metrics?.netSales || 0),
              hint: (
                <span className="flex flex-wrap items-center gap-x-2">
                  {metrics?.salesDeltaPercent !== null ? (
                    <span className={`inline-flex items-center gap-0.5 ${(metrics?.salesDeltaPercent || 0) >= 0 ? "text-ok" : "text-danger"}`}>
                      {(metrics?.salesDeltaPercent || 0) >= 0 ? (
                        <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" />
                      ) : (
                        <ArrowDownRight aria-hidden="true" className="h-3.5 w-3.5" />
                      )}
                      {(metrics?.salesDeltaPercent || 0) >= 0 ? "Up " : "Down "}
                      {Math.abs(metrics?.salesDeltaPercent || 0)}% vs previous
                    </span>
                  ) : (
                    <span>No previous data</span>
                  )}
                  {(metrics?.totalReturns || 0) > 0 && <span>Returns: {formatMoney(metrics?.totalReturns || 0)}</span>}
                </span>
              ),
            },
            {
              id: "bills",
              label: "Bills Issued",
              value: metrics?.billsIssuedCount || 0,
              hint: <>Average ticket {formatMoney(metrics?.averageTicket || 0)}</>,
            },
            {
              id: "split",
              label: "Digital / Cash Split",
              value: `${formatCompact(metrics?.payments.digitalTotal || 0)} / ${formatCompact(metrics?.payments.cash || 0)}`,
              hint: (
                <>
                  {metrics?.payments.digitalPercent || 0}% Digital Collections
                  {(metrics?.payments.credit || 0) > 0 && <> · Credit: {formatCompact(metrics?.payments.credit || 0)}</>}
                </>
              ),
            },
            {
              id: "expiry",
              label: `Near Expiry (${metrics?.nearExpiry.thresholdDays || 60}D)`,
              value: (
                <span className="inline-flex items-center gap-1.5">
                  {(metrics?.nearExpiry.count || 0) > 0 && <AlertTriangle aria-hidden="true" className="h-4 w-4 text-warn" />}
                  {metrics?.nearExpiry.count || 0} Batches
                </span>
              ),
              hint: (
                <Link to="/stock?tab=expiry" className="text-accent hover:underline">
                  View expiry ledger (F3)
                </Link>
              ),
            },
          ]}
        />
      )}

      {/* Main Grid: Recent Transactions & Statutory Summary */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Recent Completed Invoices & Returns (2 cols) */}
        <div className="lg:col-span-2 rounded border border-line bg-surface shadow-2xs overflow-hidden flex flex-col">
          <div className="flex flex-wrap items-center justify-between border-b border-line px-4 py-3 gap-2 bg-canvas">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-accent" />
              <h3 className="text-sm font-semibold text-ink">Recent Completed Invoices & Returns</h3>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-2" />
                <input
                  type="text"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="Filter bills, customers..."
                  className="h-7.5 w-48 rounded border border-line bg-surface pl-8 pr-2.5 text-xs font-medium text-ink placeholder-ink-3 focus:border-accent focus:outline-none"
                />
              </div>
              <Link
                to="/bills"
                className="text-xs font-semibold text-accent hover:underline whitespace-nowrap"
              >
                All Bills (F6) →
              </Link>
            </div>
          </div>

          <div className="flex-1 overflow-x-auto max-h-[380px]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-canvas text-ink-2 border-b border-line z-10">
                <tr>
                  <th className="px-4 py-2.5 text-xs font-semibold ">Document No</th>
                  <th className="px-4 py-2.5 text-xs font-semibold ">Date / Time</th>
                  <th className="px-4 py-2.5 text-xs font-semibold ">Customer</th>
                  <th className="px-4 py-2.5 text-xs font-semibold text-right">Amount</th>
                  <th className="px-4 py-2.5 text-xs font-semibold ">Tender</th>
                  <th className="px-4 py-2.5 text-xs font-semibold text-center">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line-soft">
                {filteredDocuments.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-ink-2">
                      {filterQuery ? "No records matching filter." : "No transactions recorded yet in the database."}
                    </td>
                  </tr>
                ) : (
                  filteredDocuments.map((doc) => {
                    const isReturn = doc.documentType === "sales_return" || doc.documentType === "credit_note";
                    return (
                      <tr
                        key={doc.id}
                        onClick={() => navigate("/bills")}
                        className="hover:bg-surface-hover transition-colors cursor-pointer"
                      >
                        <td className="px-4 py-2.5 font-semibold font-mono">
                          <div className="flex items-center gap-1.5">
                            <span className={isReturn ? "text-danger" : "text-accent"}>{doc.documentNumber}</span>
                            {isReturn && (
                              <span className="rounded bg-danger-bg px-1.5 py-0.2 text-xs font-semibold text-danger border border-danger-line">
                                RETURN
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-ink-2 font-mono text-xs">
                          {doc.time ? `${doc.date} ${doc.time}` : doc.date}
                        </td>
                        <td className="px-4 py-2.5 text-ink font-semibold truncate max-w-[150px]">
                          {doc.customerName}
                        </td>
                        <td
                          className={`px-4 py-2.5 font-semibold font-mono text-right tabular-nums ${
                            isReturn ? "text-danger" : "text-ink"
                          }`}
                        >
                          {isReturn ? `- ${formatMoney(Math.abs(doc.amount))}` : formatMoney(doc.amount)}
                        </td>
                        <td className="px-4 py-2.5 text-ink-2 capitalize">{doc.paymentMode}</td>
                        <td className="px-4 py-2.5 text-center">
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-mono font-semibold uppercase ${
                              doc.paymentStatus === "cancelled"
                                ? "bg-danger-bg text-danger border border-danger-line"
                                : doc.paymentStatus === "unpaid"
                                ? "bg-warn-bg text-warn border border-warn-line"
                                : "bg-accent-soft text-accent border border-accent"
                            }`}
                          >
                            {doc.paymentStatus}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Quick Reports & Statutory Tax View (1 col) */}
        <div className="space-y-4">
          {/* Statutory GST Widget */}
          <div className="rounded border border-line bg-surface p-4 shadow-2xs">
            <div className="flex items-center justify-between mb-3 border-b border-line pb-2">
              <h3 className="text-sm font-semibold text-ink">Statutory GST Quick View</h3>
              <span className="rounded-full bg-canvas border border-line px-2 py-0.5 text-xs font-mono font-semibold text-ink-2">
                {metrics?.period.label}
              </span>
            </div>

            <div className="space-y-2 text-xs">
              {metrics?.gst.slabs.length === 0 ? (
                <div className="py-4 text-center text-ink-2">
                  <p>No taxable sales recorded in this period.</p>
                  <p className="text-xs text-ink-3 font-mono mt-1">₹ 0.00 Tax Accrued</p>
                </div>
              ) : (
                metrics?.gst.slabs.map((slab) => (
                  <div key={slab.rate} className="flex items-center justify-between py-1 border-b border-line-soft">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-ink">GST {slab.rate}%:</span>
                      <span className="text-ink-2 font-mono text-xs">
                        (Taxable: {formatCompact(slab.taxableValue)})
                      </span>
                    </div>
                    <span className="font-semibold font-mono text-ink">{formatMoney(slab.totalTax)}</span>
                  </div>
                ))
              )}

              <div className="flex justify-between py-2 font-semibold font-mono text-accent pt-2 border-t border-line text-sm">
                <span>Total Tax Accrued:</span>
                <span>{formatMoney(metrics?.gst.totalTaxAccrued || 0)}</span>
              </div>
            </div>

            <Link
              to="/reports"
              className="mt-3 block text-center rounded bg-canvas py-2 text-xs font-semibold text-ink hover:bg-surface-hover transition-colors border border-line"
            >
              Generate GSTR-1 & HSN Summary (F4) →
            </Link>
          </div>

          {/* Quick Operational Actions & Held Bills */}
          <div className="rounded border border-line bg-surface p-4 shadow-2xs space-y-3">
            <h3 className="text-xs font-semibold text-ink-2 ">Quick Operational Actions</h3>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <Link
                to="/returns/sales"
                className="flex items-center gap-1.5 rounded border border-line bg-surface p-2 font-semibold text-ink hover:bg-surface-hover transition-colors"
              >
                <DollarSign className="h-3.5 w-3.5 text-accent shrink-0" />
                <span>Sales Return</span>
              </Link>

              <Link
                to="/returns/debit-notes"
                className="flex items-center gap-1.5 rounded border border-line bg-surface p-2 font-semibold text-ink hover:bg-surface-hover transition-colors"
              >
                <Building2 className="h-3.5 w-3.5 text-accent shrink-0" />
                <span>B2B Returns</span>
              </Link>

              <Link
                to="/stock"
                className="flex items-center gap-1.5 rounded border border-line bg-surface p-2 font-semibold text-ink hover:bg-surface-hover transition-colors"
              >
                <Layers className="h-3.5 w-3.5 text-accent shrink-0" />
                <span>Stock Ledger</span>
              </Link>

              <Link
                to="/pos?held=1"
                className="flex items-center justify-between rounded border border-line bg-surface p-2 font-semibold text-ink hover:bg-surface-hover transition-colors"
              >
                <div className="flex items-center gap-1.5">
                  <PauseCircle className="h-3.5 w-3.5 text-warn shrink-0" />
                  <span>Held Bills</span>
                </div>
                {(metrics?.heldBillsCount || 0) > 0 && (
                  <span className="rounded-full bg-warn-bg text-warn border border-warn-line px-1.5 py-0.2 text-xs font-semibold font-mono">
                    {metrics?.heldBillsCount}
                  </span>
                )}
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
