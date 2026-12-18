import React, { useState } from "react";
import { X, Check, RotateCcw, AlertTriangle, ShieldCheck } from "lucide-react";
import { posCartService } from "../lib/billing/posCartService";
import type { CompanyTaxMode } from "../lib/tax-engine/taxEngine";

interface TaxOverrideModalProps {
  isOpen: boolean;
  onClose: () => void;
  onApplied: () => void;
}

export const TaxOverrideModal: React.FC<TaxOverrideModalProps> = ({
  isOpen,
  onClose,
  onApplied,
}) => {
  if (!isOpen) return null;

  const currentActive = posCartService.getActiveTaxMode();
  const [selectedGstType, setSelectedGstType] = useState<"regular" | "composition" | "no_tax">(currentActive.gstType);
  const [selectedTaxMode, setSelectedTaxMode] = useState<CompanyTaxMode>(currentActive.taxMode);

  const handleApply = () => {
    posCartService.setTaxOverride({
      gstType: selectedGstType,
      taxMode: selectedTaxMode,
    });
    onApplied();
    onClose();
  };

  const handleReset = () => {
    posCartService.clearTaxOverride();
    onApplied();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
      <div className="w-full max-w-md rounded-2xl border border-line bg-surface shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-accent" />
            <h3 className="text-sm font-semibold text-ink">Bill Tax Mode Override</h3>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-ink-2 hover:bg-surface-hover hover:text-ink cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 space-y-4">
          <div className="rounded-xl border border-warn-line bg-warn-bg p-3 text-xs text-warn flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              This override applies exclusively to the <strong>active bill</strong>. It will automatically reset once this bill is finalized or cleared.
            </span>
          </div>

          <div>
            <label className="block text-xs font-semibold text-ink-2 mb-1.5">
              Statutory Tax Regime (GST Type)
            </label>
            <div className="grid grid-cols-1 gap-2">
              {[
                { id: "regular", label: "GST Regular (Tax Invoice)", desc: "Calculates statutory CGST/SGST/IGST tax lines" },
                { id: "composition", label: "Composition Scheme (Bill of Supply)", desc: "0% GST, no tax charged to customer" },
                { id: "no_tax", label: "Unregistered / No Tax (Bill of Supply)", desc: "0% GST, issues statutory Bill of Supply" },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSelectedGstType(opt.id as any)}
                  className={`flex items-start text-left gap-3 rounded-xl border p-3 transition-colors cursor-pointer ${
                    selectedGstType === opt.id
                      ? "border-accent bg-accent-soft"
                      : "border-line bg-surface hover:bg-surface-hover"
                  }`}
                >
                  <div className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                    selectedGstType === opt.id ? "border-accent bg-accent text-accent-ink" : "border-line"
                  }`}>
                    {selectedGstType === opt.id && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-ink">{opt.label}</div>
                    <div className="text-xs text-ink-2 mt-0.5">{opt.desc}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {selectedGstType === "regular" && (
            <div>
              <label className="block text-xs font-semibold text-ink-2 mb-1.5">
                Pricing Calculation Basis
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedTaxMode("inclusive")}
                  className={`rounded-xl border p-2.5 text-center text-xs font-semibold transition-colors cursor-pointer ${
                    selectedTaxMode === "inclusive"
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-line text-ink hover:bg-surface-hover"
                  }`}
                >
                  GST Inclusive
                  <div className="text-xs text-ink-2 font-normal mt-0.5">MRP includes tax</div>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedTaxMode("exclusive")}
                  className={`rounded-xl border p-2.5 text-center text-xs font-semibold transition-colors cursor-pointer ${
                    selectedTaxMode === "exclusive"
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-line text-ink hover:bg-surface-hover"
                  }`}
                >
                  GST Exclusive
                  <div className="text-xs text-ink-2 font-normal mt-0.5">Tax added on top</div>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-line bg-surface-subtle px-5 py-3">
          <button
            type="button"
            onClick={handleReset}
            className="flex items-center gap-1.5 rounded-xl border border-line px-3 py-1.5 text-xs font-semibold text-ink-2 hover:bg-surface-hover hover:text-ink cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset to Store Defaults</span>
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl px-3 py-1.5 text-xs font-semibold text-ink-2 hover:bg-surface-hover cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleApply}
              className="rounded-xl bg-accent hover:opacity-90 px-4 py-1.5 text-xs font-semibold text-accent-ink shadow-xs cursor-pointer"
            >
              Apply Override
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
