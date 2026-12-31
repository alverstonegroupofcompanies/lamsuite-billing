import React, { useEffect } from "react";
import { formatINR } from "../ui/format";
import {
  CheckCircle,
  AlertTriangle,
  AlertCircle,
  X,
  FileCheck,
  Building2,
  Receipt,
  DollarSign,
} from "lucide-react";
import { useModalEscape } from "../../lib/ui/modalEscapeManager";
import { TREATMENT_LABELS } from "../../lib/purchases/chargesGrid";
import type { ChargeTreatment } from "../../lib/tax-engine/taxEngine";

export interface PostValidationCheckSummary {
  supplierName: string;
  supplierInvoiceNo: string;
  purchaseDate: string;
  itemCount: number;
  totalUnits: number;
  netPayable: number;
  paymentType?: "cash" | "credit";
  supplierInvoiceTotal?: number;
  difference: number;
  duplicateWarning?: string | null;
  expiredBatches: { product_name: string; batch_no: string; expiry_date: string }[];
  nearExpiryBatches: { product_name: string; batch_no: string; expiry_date: string }[];
  negativeMarginItems: { product_name: string; margin: number; purchase_rate: number; selling_rate: number }[];
  missingHsnGstItems: { product_name: string }[];
  zeroRateItems?: { product_name: string; batch_no: string }[];
  /**
   * CR-C / PUR-007: the extra costs the bill posts, so the operator sees the charges they keyed
   * with Alt+F before committing — the summary is the last stop before the payable is written.
   */
  charges?: {
    head_name: string;
    amount: number;
    gst_percent: number;
    treatment: string;
    paid_separately: boolean;
  }[];
  chargeTotal?: number;
  separateChargeTotal?: number;
  hasBlockers: boolean;
}

interface PurchasePostSummaryModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirmPost: () => void;
  checks: PostValidationCheckSummary;
  isPosting?: boolean;
}

export const PurchasePostSummaryModal: React.FC<PurchasePostSummaryModalProps> = ({
  isOpen,
  onClose,
  onConfirmPost,
  checks,
  isPosting = false,
}) => {
  useModalEscape(isOpen, onClose);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" && !checks.hasBlockers && !isPosting) {
        e.preventDefault();
        onConfirmPost();
      } else if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, checks.hasBlockers, isPosting, onConfirmPost, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 font-sans select-none duration-100"
    >
      <div className="w-full max-w-xl rounded bg-surface shadow-dialog border border-line overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5 bg-canvas">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded bg-accent-soft text-accent">
              <FileCheck className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-ink">Post Purchase Inward Bill (F12)</h3>
              <p className="text-xs text-ink-2">
                Review statutory, batch stock & ledger verification checks
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-ink-2 hover:text-ink rounded p-1 transition-colors hover:bg-surface cursor-pointer"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {/* Summary Row */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="rounded bg-canvas p-2.5 border border-line">
              <span className="text-xs font-semibold text-ink-2 ">Supplier</span>
              <p className="font-semibold text-xs text-ink truncate mt-0.5">{checks.supplierName}</p>
            </div>
            <div className="rounded bg-canvas p-2.5 border border-line">
              <span className="text-xs font-semibold text-ink-2 ">Bill Number</span>
              <p className="font-semibold text-xs font-mono text-ink mt-0.5">{checks.supplierInvoiceNo}</p>
            </div>
            <div className="rounded bg-canvas p-2.5 border border-line">
              <span className="text-xs font-semibold text-ink-2 ">Items / Units</span>
              <p className="font-semibold text-xs font-mono text-ink mt-0.5">{checks.itemCount} / {checks.totalUnits}</p>
            </div>
            <div className="rounded bg-canvas p-2.5 border border-line">
              <span className="text-xs font-semibold text-ink-2 ">Net Payable</span>
              <p className="font-semibold text-sm font-mono text-accent mt-0.5">{formatINR(checks.netPayable)}</p>
            </div>
          </div>

          {/* Supplier Total Reconciliation Check */}
          {checks.supplierInvoiceTotal !== undefined && (
            <div
              className={`flex items-center justify-between p-3 rounded border ${
                Math.abs(checks.difference) < 0.05
                  ? "bg-ok-bg border-ok-line text-ok"
                  : "bg-warn-bg border-warn-line text-warn"
              }`}
            >
              <div className="flex items-center gap-2">
                <Receipt className="h-4 w-4 shrink-0" />
                <div>
                  <span className="font-semibold">Vendor Total Verification:</span>
                  <span className="ml-1 font-mono">{formatINR(checks.supplierInvoiceTotal)} vs {formatINR(checks.netPayable)}</span>
                </div>
              </div>
              <span className="font-semibold font-mono text-xs">
                {Math.abs(checks.difference) < 0.05
                  ? "✓ Perfect Match (₹0.00)"
                  : checks.difference > 0
                  ? `▲ Over by ₹${checks.difference.toFixed(2)}`
                  : `▼ Short by ₹${Math.abs(checks.difference).toFixed(2)}`}
              </span>
            </div>
          )}

          {/* Duplicate Bill Warning */}
          {checks.duplicateWarning && (
            <div className="flex items-center gap-2 rounded bg-warn-bg p-3 text-warn border border-warn-line">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{checks.duplicateWarning}</span>
            </div>
          )}

          {/* Blockers: Expired Batches */}
          {checks.expiredBatches.length > 0 && (
            <div className="rounded bg-danger-bg p-3 text-danger border border-danger-line space-y-1">
              <div className="flex items-center gap-2 font-semibold">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>Expired Batches Detected ({checks.expiredBatches.length}) — Cannot Inward</span>
              </div>
              <ul className="list-disc list-inside text-xs pl-2 font-mono">
                {checks.expiredBatches.map((b, i) => (
                  <li key={i}>{b.product_name} (Batch: {b.batch_no}, Exp: {b.expiry_date})</li>
                ))}
              </ul>
            </div>
          )}

          {/* Warnings: Near-Expiry Batches */}
          {checks.nearExpiryBatches.length > 0 && (
            <div className="rounded bg-warn-bg p-3 text-warn border border-warn-line space-y-1">
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>Near-Expiry Items (&lt; 90 Days)</span>
              </div>
              <ul className="list-disc list-inside text-xs pl-2 font-mono">
                {checks.nearExpiryBatches.map((b, i) => (
                  <li key={i}>{b.product_name} (Batch: {b.batch_no}, Exp: {b.expiry_date})</li>
                ))}
              </ul>
            </div>
          )}

          {/* Warnings: lines bought for nothing */}
          {(checks.zeroRateItems?.length ?? 0) > 0 && (
            <div className="rounded bg-warn-bg p-3 text-warn border border-warn-line space-y-1">
              <div className="flex items-center gap-2 font-semibold">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>Purchase rate is ₹0.00. Check before posting.</span>
              </div>
              <ul className="list-disc list-inside text-xs pl-2 font-mono">
                {checks.zeroRateItems!.map((z, i) => (
                  <li key={i}>{z.product_name} (batch {z.batch_no || "—"})</li>
                ))}
              </ul>
            </div>
          )}

          {/* Warnings: Negative Margin Lines */}
          {checks.negativeMarginItems.length > 0 && (
            <div className="rounded bg-danger-bg p-3 text-danger border border-danger-line space-y-1">
              <div className="flex items-center gap-2 font-semibold">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>Negative Margin Alert: Selling Price Below Purchase Cost!</span>
              </div>
              <ul className="list-disc list-inside text-xs pl-2 font-mono">
                {checks.negativeMarginItems.map((m, i) => (
                  <li key={i}>
                    {m.product_name}: Margin {m.margin.toFixed(1)}% (Cost: {formatINR(m.purchase_rate)}, Sell: {formatINR(m.selling_rate)})
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Missing HSN or GST */}
          {checks.missingHsnGstItems.length > 0 && (
            <div className="rounded bg-canvas p-3 border border-line text-ink-2 space-y-1">
              <span className="font-semibold text-ink">Missing HSN Code ({checks.missingHsnGstItems.length} items)</span>
              <p className="text-xs">Recommended for statutory GSTR-2B ITC filing.</p>
            </div>
          )}

          {/* Charges keyed with Alt+F (PUR-007) */}
          {checks.charges && checks.charges.length > 0 && (
            <div
              data-charge-summary-block="true"
              className="rounded bg-canvas p-3 border border-line space-y-1.5"
            >
              <div className="flex items-center gap-2">
                <DollarSign className="h-4 w-4 shrink-0 text-accent" />
                <span className="font-semibold text-ink">
                  Charges on this bill ({checks.charges.length})
                </span>
              </div>
              <ul className="space-y-0.5 text-xs font-mono">
                {checks.charges.map((charge, i) => (
                  <li key={i} className="flex items-center justify-between gap-2">
                    <span className="truncate">
                      {charge.head_name}
                      <span className="text-ink-2">
                        {" · "}
                        {TREATMENT_LABELS[charge.treatment as ChargeTreatment] || charge.treatment}
                        {" · "}{charge.gst_percent}%
                      </span>
                    </span>
                    <span className="shrink-0">
                      {formatINR(charge.amount)}
                      {charge.paid_separately && (
                        <span className="text-ink-2"> outside payable</span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              {checks.chargeTotal !== undefined && (
                <p className="text-xs text-ink-2">
                  Added to payable {formatINR((checks.chargeTotal || 0))}
                  {(checks.separateChargeTotal || 0) > 0.004 &&
                    ` · paid separately outside the bill ₹${(checks.separateChargeTotal || 0).toFixed(2)}`}
                </p>
              )}
            </div>
          )}

          {/* Double-entry Impact summary */}
          <div className="rounded bg-surface-subtle p-3 border border-line space-y-1 text-xs">
            <span className="font-semibold text-ink">Ledger & Inventory Posting Summary:</span>
            <p className="text-ink-2">
              • Stock Inward: {checks.totalUnits} smallest units credited to batch inventory and negative stock offset.
            </p>
            <p className="text-ink-2">
              • Supplier Ledger:{" "}
              {checks.paymentType === "cash"
                ? `${formatINR(checks.netPayable)} recorded as paid in cash to ${checks.supplierName}. Nothing is owed.`
                : `Credit entry of ${formatINR(checks.netPayable)} posted to ${checks.supplierName}.`}
            </p>
            <p className="text-ink-2">
              • Master Rates: Product purchase rates (PTR) and trade pricing updated.
            </p>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between border-t border-line px-5 py-3.5 bg-canvas">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-line bg-surface px-4 py-2 text-xs font-semibold text-ink hover:bg-surface-hover cursor-pointer"
          >
            Esc to Return &amp; Fix
          </button>

          <button
            type="button"
            disabled={checks.hasBlockers || isPosting}
            onClick={onConfirmPost}
            className="flex items-center gap-2 rounded bg-accent px-5 py-2 text-xs font-semibold text-accent-ink shadow-xs hover:bg-accent-hover disabled:opacity-40 transition-colors cursor-pointer"
          >
            <CheckCircle className="h-4 w-4" />
            <span>{isPosting ? "Posting..." : "Confirm & Post Purchase (Enter)"}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
