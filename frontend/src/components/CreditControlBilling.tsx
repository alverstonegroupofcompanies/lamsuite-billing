import { useEffect, useState } from 'react';
import { formatINR } from "./ui/format";

export interface OverdueInvoiceSummary {
  id: number;
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  grand_total: number;
  unpaid_amount: number;
  days_overdue: number;
}

export interface CustomerCreditStatus {
  credit_control_enabled: boolean;
  is_walk_in: boolean;
  status: 'ok' | 'due_soon' | 'overdue_in_grace' | 'blocked';
  credit_hold: boolean;
  credit_hold_reason?: string | null;
  never_block: boolean;
  block_scope: 'credit_sales_only' | 'all_sales';
  overdue_amount: number;
  min_overdue_amount: number;
  oldest_due_date: string | null;
  days_overdue: number;
  grace_days_left: number | null;
  grace_ended_date: string | null;
  block_starts_on: string | null;
  overdue_invoices: OverdueInvoiceSummary[];
}

export function CreditStatusBanner({
  creditStatus,
  onReceivePayment,
}: {
  creditStatus: CustomerCreditStatus | null;
  onReceivePayment: () => void;
}) {
  if (!creditStatus || !creditStatus.credit_control_enabled) return null;
  if (creditStatus.status !== 'due_soon' && creditStatus.status !== 'overdue_in_grace') return null;

  const amt = Number(creditStatus.overdue_amount || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-warn-bg border border-warn-line text-warn text-xs"
    >
      <div>
        {creditStatus.status === 'overdue_in_grace' ? (
          <span>
            <strong>Overdue (In Grace):</strong> ₹{amt} overdue since {creditStatus.oldest_due_date} ·{' '}
            {creditStatus.grace_days_left ?? 0} day(s) left in grace (block starts {creditStatus.block_starts_on}).
          </span>
        ) : (
          <span>
            <strong>Due Soon:</strong> Customer has invoice(s) due shortly.
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={onReceivePayment}
        className="px-2.5 py-1 rounded bg-surface text-ink font-medium hover:bg-surface-hover border border-line"
      >
        Receive payment
      </button>
    </div>
  );
}

export function CreditBlockedDialog({
  open,
  customerName,
  creditStatus,
  onReceivePayment,
  onOverrideSubmit,
  onContinueCashOnly,
  onChangeCustomer,
}: {
  open: boolean;
  customerName: string;
  creditStatus: CustomerCreditStatus | null;
  onReceivePayment: () => void;
  onOverrideSubmit: (payload: {
    pin: string;
    reason: string;
    override_type: 'single_bill' | 'until_date';
    valid_until?: string;
  }) => void;
  onContinueCashOnly: () => void;
  onChangeCustomer: () => void;
}) {
  const [showOverrideForm, setShowOverrideForm] = useState(false);
  const [pin, setPin] = useState('');
  const [reason, setReason] = useState('');
  const [overrideType, setOverrideType] = useState<'single_bill' | 'until_date'>('single_bill');
  const [validUntil, setValidUntil] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (showOverrideForm) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setShowOverrideForm(false);
        }
        return;
      }
      if (e.key === '1') {
        e.preventDefault();
        onReceivePayment();
      } else if (e.key === '2') {
        e.preventDefault();
        setShowOverrideForm(true);
      } else if (e.key === '3' && creditStatus?.block_scope === 'credit_sales_only') {
        e.preventDefault();
        onContinueCashOnly();
      } else if (e.key === '4' || e.key === 'Escape') {
        e.preventDefault();
        onChangeCustomer();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, showOverrideForm, creditStatus, onReceivePayment, onContinueCashOnly, onChangeCustomer]);

  if (!open || !creditStatus) return null;

  const totalOverdue = Number(creditStatus.overdue_amount || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
      <div className="bg-surface rounded-xl max-w-lg w-full p-5 space-y-4 shadow-xl">
        <div className="border-b pb-2">
          <h2 className="text-lg font-semibold text-danger">Credit Blocked — {customerName}</h2>
          <p className="text-xs text-ink-2">
            ₹{totalOverdue} overdue ({creditStatus.days_overdue} days) · Oldest due: {creditStatus.oldest_due_date ?? 'N/A'}
          </p>
        </div>

        <div className="max-h-40 overflow-y-auto border rounded-lg divide-y text-xs">
          {(creditStatus.overdue_invoices || []).map((inv) => (
            <div key={inv.id} className="flex justify-between px-3 py-1.5">
              <span>{inv.invoice_number} (Due {inv.due_date}, {inv.days_overdue}d)</span>
              <span className="font-mono font-semibold">{formatINR(Number(inv.unpaid_amount))}</span>
            </div>
          ))}
        </div>

        {!showOverrideForm ? (
          <div className="grid grid-cols-1 gap-2 text-sm">
            <button
              type="button"
              onClick={onReceivePayment}
              className="w-full text-left px-3 py-2 rounded-lg bg-surface text-ink font-medium hover:bg-surface-hover border border-line"
            >
              [1] Receive payment now
            </button>
            <button
              type="button"
              onClick={() => setShowOverrideForm(true)}
              className="w-full text-left px-3 py-2 rounded-lg bg-accent text-accent-ink font-medium hover:bg-accent-hover"
            >
              [2] Manager override (PIN)
            </button>
            {creditStatus.block_scope === 'credit_sales_only' && (
              <button
                type="button"
                onClick={onContinueCashOnly}
                className="w-full text-left px-3 py-2 rounded-lg border border-line hover:bg-surface-subtle font-medium"
              >
                [3] Continue as cash-only
              </button>
            )}
            <button
              type="button"
              onClick={onChangeCustomer}
              className="w-full text-left px-3 py-2 rounded-lg border border-line hover:bg-surface-subtle text-ink-2"
            >
              [4 / Esc] Change customer
            </button>
          </div>
        ) : (
          <form
            className="space-y-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              onOverrideSubmit({
                pin,
                reason,
                override_type: overrideType,
                valid_until: overrideType === 'until_date' ? validUntil : undefined,
              });
            }}
          >
            <div className="flex gap-2">
              <label className="flex items-center gap-1">
                <input
                  type="radio"
                  checked={overrideType === 'single_bill'}
                  onChange={() => setOverrideType('single_bill')}
                />
                This bill only
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="radio"
                  checked={overrideType === 'until_date'}
                  onChange={() => setOverrideType('until_date')}
                />
                Promise to pay until date
              </label>
            </div>
            {overrideType === 'until_date' && (
              <input
                type="date"
                required
                className="w-full rounded border px-3 py-1.5"
                value={validUntil}
                onChange={(e) => setValidUntil(e.target.value)}
              />
            )}
            <input
              type="password"
              required
              placeholder="Approver PIN"
              className="w-full rounded border px-3 py-1.5"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
            />
            <input
              type="text"
              required
              placeholder="Reason for override"
              className="w-full rounded border px-3 py-1.5"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowOverrideForm(false)} className="px-3 py-1.5 rounded border">
                Back
              </button>
              <button type="submit" className="px-3 py-1.5 rounded bg-accent text-accent-ink">
                Authorize Override
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
