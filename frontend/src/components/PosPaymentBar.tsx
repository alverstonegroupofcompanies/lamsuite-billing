import React, { useEffect, useState } from "react";
import { QrCode } from "lucide-react";
import type { PaymentTenderLine, TenderCalculationResult } from "../lib/billing/billingTenderService";
import { formatINR } from "../components/ui/format";

/** The modes a salesperson types straight into the totals bar; the rest sit under More. */
export const BAR_TENDER_MODES = ["Cash", "UPI", "Credit"];

interface PosPaymentBarProps {
  /** Enabled payment modes, in the store's order. */
  modes: string[];
  tenders: PaymentTenderLine[];
  /** False while nothing is typed: the whole bill is then taken as cash. */
  touched: boolean;
  due: number;
  calc: TenderCalculationResult;
  disabled: boolean;
  onAmount: (mode: string, amount: number) => void;
  onSubmit: () => void;
  onLeave: () => void;
  onShowQr: () => void;
}

const amountOf = (tenders: PaymentTenderLine[], mode: string) =>
  tenders.filter((t) => t.mode === mode).reduce((sum, t) => sum + (Number(t.amount) || 0), 0);

const AmountField: React.FC<{
  id: string;
  label: string;
  value: number;
  placeholder: string;
  disabled: boolean;
  onValue: (amount: number) => void;
  onSubmit: () => void;
  onLeave: () => void;
}> = ({ id, label, value, placeholder, disabled, onValue, onSubmit, onLeave }) => {
  // The typed text is kept so that "12." or "0.5" survive while being typed.
  const [text, setText] = useState(value ? String(value) : "");

  useEffect(() => {
    setText((current) => ((parseFloat(current) || 0) === value ? current : value ? String(value) : ""));
  }, [value]);

  return (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      aria-label={`${label} amount`}
      disabled={disabled}
      value={text}
      placeholder={placeholder}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        const next = e.target.value;
        if (!/^\d*\.?\d{0,2}$/.test(next)) return;
        setText(next);
        onValue(parseFloat(next) || 0);
      }}
      onKeyDown={(e) => {
        // Function keys and chords (F12, Ctrl+S…) still belong to the billing screen.
        if (e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.key) || e.key === "Tab") return;
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          // Shift+Enter goes back a box, as everywhere else: it never saves the bill.
          if (e.shiftKey) {
            const bar = e.currentTarget.closest('[data-testid="pos-payment-bar"]');
            const boxes = Array.from(bar?.querySelectorAll("input") ?? []);
            const previous = boxes[boxes.indexOf(e.currentTarget) - 1];
            if (previous) previous.focus();
            else onLeave();
            return;
          }
          // Eight or more digits is a barcode scanned into the field, not money: never save on it.
          if (text.split(".")[0].length >= 8) {
            setText("");
            onValue(0);
            onLeave();
            return;
          }
          onSubmit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          onLeave();
        }
      }}
      className="ui-focus h-8 w-28 rounded border border-line bg-surface px-2 text-right text-base font-semibold tabular text-ink placeholder:text-ink-disabled disabled:opacity-50"
    />
  );
};

export const PosPaymentBar: React.FC<PosPaymentBarProps> = ({
  modes,
  tenders,
  touched,
  due,
  calc,
  disabled,
  onAmount,
  onSubmit,
  onLeave,
  onShowQr,
}) => {
  const shown = BAR_TENDER_MODES.filter((mode) => modes.includes(mode));
  const others = tenders.filter((t) => !shown.includes(t.mode) && t.amount > 0);

  const status = !touched
    ? { label: "Change", value: formatINR(0), tone: "text-ink-2" }
    : calc.nonCashOverpaid
    ? { label: "Too much", value: "Blocked", tone: "text-danger" }
    : !calc.isFullyPaid
    ? { label: "Balance", value: formatINR(calc.balanceRemaining), tone: "text-warn" }
    : { label: "Change", value: formatINR(calc.changeDue), tone: "text-ok" };

  return (
    <div className="flex flex-wrap items-end gap-3" data-testid="pos-payment-bar">
      {shown.map((mode, index) => (
        <div key={mode} className="flex flex-col gap-0.5">
          <span className="flex items-center justify-between gap-2 text-xs">
            <label htmlFor={`pay-${mode}`} className="font-semibold text-ink">
              {mode}
            </label>
            {mode === "UPI" && touched && amountOf(tenders, mode) > 0 ? (
              <button type="button" tabIndex={-1} onClick={onShowQr} className="flex items-center gap-1 text-accent">
                <QrCode aria-hidden="true" className="h-3 w-3" />
                QR
              </button>
            ) : (
              <span className="text-ink-3">Ctrl+{index + 1}</span>
            )}
          </span>
          <AmountField
            id={`pay-${mode}`}
            label={mode}
            value={touched ? amountOf(tenders, mode) : 0}
            placeholder={!touched && mode === "Cash" && due > 0 ? String(due) : "0"}
            disabled={disabled}
            onValue={(amount) => onAmount(mode, amount)}
            onSubmit={onSubmit}
            onLeave={onLeave}
          />
        </div>
      ))}
      {others.map((line) => (
        <div key={line.id ?? line.mode} className="flex flex-col gap-0.5">
          <span className="text-xs font-semibold text-ink">{line.mode}</span>
          <span className="flex h-8 items-center text-base font-semibold tabular text-ink">{formatINR(line.amount)}</span>
        </div>
      ))}
      <div className="flex min-w-[5.5rem] flex-col gap-0.5 text-right" aria-live="polite">
        <span className="text-xs text-ink-3">{status.label}</span>
        <span className={`flex h-8 items-center justify-end text-lg font-semibold tabular ${status.tone}`}>
          {status.value}
        </span>
      </div>
    </div>
  );
};
