import React, { useState, useEffect, useRef } from "react";
import { formatINR } from "./ui/format";
import { X, Percent, Tag, Check, Sparkles, Trash2 } from "lucide-react";
import { round2 } from "../lib/billing/billingCalculations";
import { useModalEscape } from "../lib/ui/modalEscapeManager";

interface BillDiscountModalProps {
  isOpen: boolean;
  currentDiscount: { type: "percent" | "amount"; value: number };
  taxableSubtotal: number;
  totalTax: number;
  onClose: () => void;
  onApplyDiscount: (type: "percent" | "amount", value: number) => void;
}

export const BillDiscountModal: React.FC<BillDiscountModalProps> = ({
  isOpen,
  currentDiscount,
  taxableSubtotal,
  totalTax,
  onClose,
  onApplyDiscount,
}) => {
  useModalEscape(isOpen, onClose);

  const [discType, setDiscType] = useState<"percent" | "amount">("percent");
  const [value, setValue] = useState<string>("");
  const inputRef = useRef<HTMLInputElement>(null);
  const seeded = useRef(false);

  /**
   * Seeded once per opening. The bill passes `currentDiscount` as a fresh object on every
   * render, so re-seeding whenever its identity changes would erase a figure the cashier
   * has typed the moment any master read or notice lands behind the modal.
   */
  useEffect(() => {
    if (!isOpen) {
      seeded.current = false;
      return;
    }
    if (seeded.current) return;
    seeded.current = true;
    setDiscType(currentDiscount.type || "percent");
    setValue(currentDiscount.value > 0 ? currentDiscount.value.toString() : "");
    const timer = setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 40);
    return () => clearTimeout(timer);
  }, [isOpen, currentDiscount]);

  if (!isOpen) return null;

  const numVal = Math.max(0, parseFloat(value) || 0);
  let discountAmount = 0;
  if (discType === "percent") {
    const pct = Math.min(100, numVal);
    discountAmount = round2(taxableSubtotal * (pct / 100));
  } else {
    discountAmount = round2(Math.min(taxableSubtotal, numVal));
  }

  const taxScaleRatio = taxableSubtotal > 0 && discountAmount > 0
    ? Math.max(0, (taxableSubtotal - discountAmount) / taxableSubtotal)
    : 1;
  const scaledTax = round2(totalTax * taxScaleRatio);
  const estimatedPayable = round2(Math.max(0, taxableSubtotal - discountAmount) + scaledTax);

  const handleApply = () => {
    onApplyDiscount(discType, numVal);
    onClose();
  };

  const handleClear = () => {
    onApplyDiscount("amount", 0);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleApply();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 select-none font-sans duration-100">
      <div className="w-full max-w-md rounded bg-surface shadow-dialog border border-line overflow-hidden flex flex-col">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-line flex items-center justify-between bg-canvas">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded bg-warn-bg text-warn shadow-2xs">
              <Percent className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-ink">
                Overall Bill Discount <span className="text-xs text-warn font-mono font-medium">(Alt+F2 / Ctrl+F2)</span>
              </h3>
              <p className="text-xs text-ink-2 font-medium">
                Apply special discount across entire invoice
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-ink-2 hover:text-ink rounded hover:bg-surface transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 bg-surface">
          {/* Toggle Type */}
          <div className="flex rounded bg-canvas p-1 text-xs font-semibold border border-line">
            <button
              type="button"
              onClick={() => {
                setDiscType("percent");
                inputRef.current?.focus();
              }}
              className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded transition-colors cursor-pointer ${
                discType === "percent"
                  ? "bg-surface text-warn shadow-2xs font-semibold"
                  : "text-ink-2 hover:text-ink"
              }`}
            >
              <Percent className="h-3.5 w-3.5" />
              <span>Percentage (%)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setDiscType("amount");
                inputRef.current?.focus();
              }}
              className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded transition-colors cursor-pointer ${
                discType === "amount"
                  ? "bg-surface text-warn shadow-2xs font-semibold"
                  : "text-ink-2 hover:text-ink"
              }`}
            >
              <Tag className="h-3.5 w-3.5" />
              <span>Flat Amount (₹)</span>
            </button>
          </div>

          {/* Value Input */}
          <div>
            <label className="block text-xs font-semibold text-ink-2 mb-1.5">
              {discType === "percent" ? "Discount Percentage" : "Discount Amount"}
            </label>
            <div className="relative">
              <input
                ref={inputRef}
                type="number"
                step="any"
                min="0"
                max={discType === "percent" ? 100 : taxableSubtotal}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={discType === "percent" ? "e.g. 5 or 10" : "e.g. 50 or 100"}
                className="w-full rounded border border-line bg-surface px-3.5 py-2.5 text-base font-semibold font-mono text-ink focus:border-accent focus:ring-1 focus:ring-accent outline-none"
              />
              <span className="absolute right-3.5 top-3 text-sm font-semibold font-mono text-ink-2">
                {discType === "percent" ? "%" : "₹"}
              </span>
            </div>
          </div>

          {/* Quick Presets */}
          <div>
            <span className="text-xs font-semibold text-ink-2 block mb-1.5">
              Quick Presets
            </span>
            <div className="flex flex-wrap gap-1.5">
              {(discType === "percent" ? [2, 5, 10, 15, 20] : [20, 50, 100, 200, 500]).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setValue(preset.toString());
                    inputRef.current?.focus();
                  }}
                  className="px-2.5 py-1 rounded bg-canvas hover:bg-surface text-xs font-mono font-semibold text-ink border border-line transition-colors cursor-pointer"
                >
                  {discType === "percent" ? `${preset}%` : `₹${preset}`}
                </button>
              ))}
            </div>
          </div>

          {/* Live Preview Summary Card */}
          <div className="rounded border border-line bg-canvas p-3.5 space-y-1.5 text-xs">
            <div className="flex justify-between text-ink-2">
              <span>Taxable Subtotal</span>
              <span className="font-mono font-semibold text-ink">{formatINR(taxableSubtotal)}</span>
            </div>
            <div className="flex justify-between text-warn font-semibold">
              <span className="flex items-center gap-1">
                <Sparkles className="h-3 w-3" />
                Bill Discount {discType === "percent" && numVal > 0 ? `(${numVal}%)` : ""}
              </span>
              <span className="font-mono">- {formatINR(discountAmount)}</span>
            </div>
            <div className="flex justify-between text-ink-2 text-xs">
              <span>GST Tax (Pro-rated)</span>
              <span className="font-mono">{formatINR(scaledTax)}</span>
            </div>
            <div className="pt-2 border-t border-line flex justify-between items-center text-sm font-semibold text-ink">
              <span>New Payable (approx)</span>
              <span className="text-base text-accent font-semibold font-mono">{formatINR(Math.round(estimatedPayable))}</span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-line bg-canvas flex items-center justify-between">
          <div>
            {currentDiscount.value > 0 && (
              <button
                type="button"
                onClick={handleClear}
                className="flex items-center gap-1 text-xs font-semibold text-danger hover:underline cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Remove Discount
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded border border-line text-xs font-semibold text-ink-2 hover:text-ink hover:bg-surface cursor-pointer transition-colors"
            >
              Cancel (Esc)
            </button>
            <button data-enter-primary
              type="button"
              onClick={handleApply}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded bg-accent text-xs font-semibold text-accent-ink shadow-xs hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Check className="h-4 w-4" />
              Apply Discount (Enter)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
