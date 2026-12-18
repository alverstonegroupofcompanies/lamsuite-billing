import React, { useEffect } from "react";
import { formatINR } from "../ui/format";
import {
  CheckCircle,
  Barcode,
  Printer,
  CreditCard,
  PlusCircle,
  X,
  FileText,
} from "lucide-react";
import { useModalEscape } from "../../lib/ui/modalEscapeManager";

interface PurchasePostSuccessModalProps {
  isOpen: boolean;
  onClose: () => void;
  purchaseNumber: string;
  purchaseId: string;
  grandTotal: number;
  itemCount: number;
  supplierName: string;
  onPrintLabels: () => void;
  onPrintVoucher: () => void;
  onPaySupplier: () => void;
  onNewBill: () => void;
  /** Whether the server has accepted the bill. Omitted is read as not yet accepted (PUR-01). */
  syncState?: "synced" | "pending";
  /** The server's reason when it refused the bill. */
  syncMessage?: string;
}

export const PurchasePostSuccessModal: React.FC<PurchasePostSuccessModalProps> = ({
  isOpen,
  onClose,
  purchaseNumber,
  purchaseId,
  grandTotal,
  itemCount,
  supplierName,
  onPrintLabels,
  onPrintVoucher,
  onPaySupplier,
  onNewBill,
  syncState,
  syncMessage,
}) => {
  useModalEscape(isOpen, onClose);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (key === "l") {
        e.preventDefault();
        onPrintLabels();
      } else if (key === "p") {
        e.preventDefault();
        onPrintVoucher();
      } else if (key === "s") {
        e.preventDefault();
        onPaySupplier();
      } else if (key === "n" || (e.ctrlKey && e.shiftKey && key === "n")) {
        e.preventDefault();
        onNewBill();
      } else if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onPrintLabels, onPrintVoucher, onPaySupplier, onNewBill, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 font-sans select-none duration-100"
    >
      <div className="w-full max-w-md rounded bg-surface shadow-dialog border border-line overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-5 py-4 bg-canvas">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-full bg-ok-bg text-ok border border-ok-line">
              <CheckCircle className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-ink">
                {syncState === "synced" ? "Purchase Bill Posted!" : "Purchase Bill Saved on This Till"}
              </h3>
              <p className="text-xs font-mono font-semibold text-accent">{purchaseNumber}</p>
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

        {/* Info */}
        <div className="p-5 space-y-4 text-xs">
          <div className="rounded bg-surface-subtle p-3.5 border border-line flex items-center justify-between font-mono">
            <div>
              <p className="text-xs text-ink-2 font-sans font-semibold">Supplier</p>
              <p className="font-semibold text-xs text-ink truncate max-w-[200px]">{supplierName}</p>
            </div>
            <div className="text-right">
              <p className="text-xs text-ink-2 font-sans font-semibold">Total Inward</p>
              <p className="font-semibold text-base text-accent">{formatINR(grandTotal)}</p>
            </div>
          </div>

          {syncState === "synced" ? (
            <p className="text-xs text-ink-2 text-center" data-testid="purchase-sync-state">
              Posted to the server: batch stock credited &amp; supplier ledger updated. Select next action with hotkey:
            </p>
          ) : syncMessage ? (
            <p
              role="alert"
              data-testid="purchase-sync-state"
              className="text-xs text-center rounded border border-danger-line bg-danger-bg text-danger p-2"
            >
              Saved on this till only. The server refused this bill: {syncMessage}. It stays in the sync queue until it is corrected.
            </p>
          ) : (
            <p className="text-xs text-ink-2 text-center" data-testid="purchase-sync-state">
              Saved on this till. It will be posted to the server when the connection is back. Select next action with hotkey:
            </p>
          )}

          {/* Action options */}
          <div className="grid grid-cols-1 gap-2 pt-1">
            <button
              type="button"
              onClick={onPrintLabels}
              className="flex items-center justify-between rounded border border-line bg-surface hover:bg-surface-hover p-3 text-xs font-semibold text-ink transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <Barcode className="h-4 w-4 text-accent" />
                <span>Print Barcode &amp; Shelf Labels</span>
              </div>
              <kbd className="rounded bg-canvas border border-line px-2 py-0.5 text-xs font-mono text-ink-2">
                L
              </kbd>
            </button>

            <button
              type="button"
              onClick={onPrintVoucher}
              className="flex items-center justify-between rounded border border-line bg-surface hover:bg-surface-hover p-3 text-xs font-semibold text-ink transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <Printer className="h-4 w-4 text-accent" />
                <span>Print Inward Voucher (A4 / Thermal)</span>
              </div>
              <kbd className="rounded bg-canvas border border-line px-2 py-0.5 text-xs font-mono text-ink-2">
                P
              </kbd>
            </button>

            <button
              type="button"
              onClick={onPaySupplier}
              className="flex items-center justify-between rounded border border-line bg-surface hover:bg-surface-hover p-3 text-xs font-semibold text-ink transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <CreditCard className="h-4 w-4 text-accent" />
                <span>Pay Supplier Now (Split Tender)</span>
              </div>
              <kbd className="rounded bg-canvas border border-line px-2 py-0.5 text-xs font-mono text-ink-2">
                S
              </kbd>
            </button>

            <button
              type="button"
              onClick={onNewBill}
              className="flex items-center justify-between rounded bg-accent hover:bg-accent-hover text-accent-ink p-3 text-xs font-semibold transition-colors cursor-pointer shadow-xs mt-1"
            >
              <div className="flex items-center gap-2.5">
                <PlusCircle className="h-4 w-4" />
                <span>Start New Purchase Bill</span>
              </div>
              <kbd className="rounded bg-scrim px-2 py-0.5 text-xs font-mono text-white/90">
                N
              </kbd>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
