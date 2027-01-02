import React, { useState, useEffect, useRef } from "react";
import { formatINR } from "./ui/format";
import { X, Check, RotateCcw, Calculator, ArrowRightLeft } from "lucide-react";
import { round2, computeAutoRoundOff } from "../lib/billing/billingCalculations";
import { useModalEscape } from "../lib/ui/modalEscapeManager";

interface RoundOffModalProps {
  isOpen: boolean;
  netBeforeRound: number;
  currentRoundOff: number;
  isManual: boolean;
  onClose: () => void;
  onApplyRoundOff: (manualAmount: number | null) => void;
}

export const RoundOffModal: React.FC<RoundOffModalProps> = ({
  isOpen,
  netBeforeRound,
  currentRoundOff,
  isManual,
  onClose,
  onApplyRoundOff,
}) => {
  useModalEscape(isOpen, onClose);

  const [entryMode, setEntryMode] = useState<"round_off" | "final_total">("final_total");
  const [roundOffInput, setRoundOffInput] = useState<string>("");
  const [finalTotalInput, setFinalTotalInput] = useState<string>("");
  const inputRef = useRef<HTMLInputElement>(null);

  const autoRo = computeAutoRoundOff(netBeforeRound);

  useEffect(() => {
    if (isOpen) {
      const activeRo = isManual ? currentRoundOff : autoRo.roundOff;
      const activeFinal = round2(netBeforeRound + activeRo);
      setRoundOffInput(activeRo !== 0 ? activeRo.toString() : "0");
      setFinalTotalInput(activeFinal.toString());
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 40);
    }
  }, [isOpen, netBeforeRound, currentRoundOff, isManual]);

  if (!isOpen) return null;

  const handleRoundOffChange = (val: string) => {
    setRoundOffInput(val);
    const num = parseFloat(val) || 0;
    const calcFinal = round2(netBeforeRound + num);
    setFinalTotalInput(calcFinal.toString());
  };

  const handleFinalTotalChange = (val: string) => {
    setFinalTotalInput(val);
    const num = parseFloat(val) || 0;
    const calcRo = round2(num - netBeforeRound);
    setRoundOffInput(calcRo.toString());
  };

  const effectiveRoundOff = round2(parseFloat(roundOffInput) || 0);
  const effectiveFinal = round2(Math.max(0, netBeforeRound + effectiveRoundOff));

  const handleApply = () => {
    onApplyRoundOff(effectiveRoundOff);
    onClose();
  };

  const handleResetAuto = () => {
    onApplyRoundOff(null); // null means revert to auto statutory round-off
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
            <div className="p-2 rounded bg-accent-soft text-accent shadow-2xs">
              <Calculator className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-ink">
                  Adjust Round-Off / Net Payable <span className="text-xs text-accent font-mono font-medium">(Alt+R)</span>
                </h3>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-mono font-semibold ${
                    effectiveRoundOff < 0
                      ? "bg-warn-bg text-warn border border-warn-line"
                      : effectiveRoundOff > 0
                      ? "bg-accent-soft text-accent border border-accent"
                      : "bg-canvas text-ink-2 border border-line"
                  }`}
                >
                  Delta: {effectiveRoundOff >= 0 ? `+₹${effectiveRoundOff.toFixed(2)}` : `-₹${Math.abs(effectiveRoundOff).toFixed(2)}`}
                </span>
              </div>
              <p className="text-xs text-ink-2 font-medium">
                Customize statutory rounding or override final invoice amount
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
          {/* Mode Switcher */}
          <div className="flex rounded bg-canvas p-1 text-xs font-semibold border border-line">
            <button
              type="button"
              onClick={() => {
                setEntryMode("final_total");
                setTimeout(() => inputRef.current?.focus(), 20);
              }}
              className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded transition-colors cursor-pointer ${
                entryMode === "final_total"
                  ? "bg-surface text-accent shadow-2xs font-semibold"
                  : "text-ink-2 hover:text-ink"
              }`}
            >
              <span>Desired Final Payable (₹)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setEntryMode("round_off");
                setTimeout(() => inputRef.current?.focus(), 20);
              }}
              className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded transition-colors cursor-pointer ${
                entryMode === "round_off"
                  ? "bg-surface text-accent shadow-2xs font-semibold"
                  : "text-ink-2 hover:text-ink"
              }`}
            >
              <span>Round-off Delta (+/− ₹)</span>
            </button>
          </div>

          {/* Primary Input */}
          <div>
            <label className="block text-xs font-semibold text-ink-2 mb-1.5">
              {entryMode === "final_total"
                ? "Enter Target Net Payable Amount (₹)"
                : "Enter Round-off Delta (+ or - ₹)"}
            </label>
            <div className="relative">
              {entryMode === "final_total" ? (
                <input
                  ref={inputRef}
                  type="number"
                  step="any"
                  min="0"
                  value={finalTotalInput}
                  onChange={(e) => handleFinalTotalChange(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder="e.g. 150.00"
                  className="w-full rounded border border-line bg-surface px-3.5 py-2.5 text-base font-semibold font-mono text-ink focus:border-accent focus:ring-1 focus:ring-accent outline-none"
                />
              ) : (
                <input
                  ref={inputRef}
                  type="number"
                  step="any"
                  value={roundOffInput}
                  onChange={(e) => handleRoundOffChange(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder="e.g. -0.40 or +0.60"
                  className="w-full rounded border border-line bg-surface px-3.5 py-2.5 text-base font-semibold font-mono text-ink focus:border-accent focus:ring-1 focus:ring-accent outline-none"
                />
              )}
              <span className="absolute right-3.5 top-3 text-sm font-semibold font-mono text-ink-2">₹</span>
            </div>
          </div>

          {/* Live Calculation Preview */}
          <div className="rounded border border-line bg-canvas p-3.5 space-y-2 text-xs">
            <div className="flex justify-between text-ink-2">
              <span>Amount Before Round-Off</span>
              <span className="font-mono font-semibold text-ink">{formatINR(netBeforeRound)}</span>
            </div>
            <div className="flex justify-between items-center text-ink">
              <span className="flex items-center gap-1 font-semibold text-ink-2">
                <ArrowRightLeft className="h-3.5 w-3.5 text-accent" />
                Round-off Adjustment
              </span>
              <span className={`font-mono font-semibold ${effectiveRoundOff < 0 ? "text-warn" : effectiveRoundOff > 0 ? "text-accent" : "text-ink-2"}`}>
                {effectiveRoundOff > 0 ? `+ ₹ ${effectiveRoundOff.toFixed(2)}` : effectiveRoundOff < 0 ? `- ₹ ${Math.abs(effectiveRoundOff).toFixed(2)}` : `₹ 0.00`}
              </span>
            </div>
            <div className="pt-2 border-t border-line flex justify-between items-center text-sm font-semibold text-ink">
              <span>Final Grand Total</span>
              <span className="text-lg text-accent font-semibold font-mono">{formatINR(effectiveFinal)}</span>
            </div>
          </div>

          {/* Statutory Auto-Roundoff Recommendation */}
          <div className="flex items-center justify-between rounded bg-canvas border border-line p-2.5 text-xs">
            <div>
              <span className="text-xs font-semibold text-accent block">Statutory Auto Round</span>
              <span className="text-ink-2 font-medium">
                Nearest ₹ : <strong className="text-ink font-mono">{formatINR(autoRo.grandTotal)}</strong> ({autoRo.roundOff >= 0 ? `+₹${autoRo.roundOff.toFixed(2)}` : `-₹${Math.abs(autoRo.roundOff).toFixed(2)}`})
              </span>
            </div>
            <button
              type="button"
              onClick={handleResetAuto}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-surface border border-line text-accent hover:bg-accent-soft text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Use Auto
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-line bg-canvas flex items-center justify-end gap-2">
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
            className="flex items-center gap-1.5 px-4 py-1.5 rounded bg-accent hover:opacity-90 text-xs font-semibold text-accent-ink shadow-xs transition-opacity cursor-pointer"
          >
            <Check className="h-4 w-4" />
            Apply Round-Off (Enter)
          </button>
        </div>
      </div>
    </div>
  );
};
