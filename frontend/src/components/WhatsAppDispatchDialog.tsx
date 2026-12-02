import React, { useEffect, useRef, useState } from "react";
import { MessageCircle, Send, X } from "lucide-react";
import { ModalLayer } from "../lib/modal/CentralModalManager";

export interface WhatsAppSendOutcome {
  success: boolean;
  error?: string;
}

interface WhatsAppDispatchDialogProps {
  isOpen: boolean;
  invoiceNumber?: string;
  /** Prefills the field; the operator can replace it with any other number. */
  customerPhone?: string;
  onClose: () => void;
  onSend: (phone: string) => Promise<WhatsAppSendOutcome>;
}

const onlyDigits = (value: string): string => value.replace(/\D/g, "");

/**
 * Number prompt shown before every manual WhatsApp dispatch, so a bill can go to
 * a number other than the one recorded against the customer.
 */
export const WhatsAppDispatchDialog: React.FC<WhatsAppDispatchDialogProps> = ({
  isOpen,
  invoiceNumber,
  customerPhone,
  onClose,
  onSend,
}) => {
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const customerDigits = onlyDigits(customerPhone || "");
  const hasCustomerNumber = customerDigits.length >= 10;
  const digits = onlyDigits(phone);
  const valid = digits.length >= 10;
  const showsCustomerNumber = hasCustomerNumber && digits === customerDigits;

  useEffect(() => {
    if (!isOpen) return;
    setPhone((customerPhone || "").trim());
    setError(null);
    setBusy(false);
    const timer = window.setTimeout(() => {
      const el = inputRef.current;
      if (!el || document.activeElement === el) return;
      el.focus();
      el.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [isOpen, customerPhone]);

  if (!isOpen) return null;

  const handleSend = async () => {
    if (busy) return;
    if (!valid) {
      setError("Enter a mobile number with at least 10 digits.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const outcome = await onSend(digits);
      if (outcome.success) {
        onClose();
      } else {
        setError(outcome.error || "Could not send the bill on WhatsApp. Please try again.");
      }
    } catch (err: any) {
      setError(err?.message || "Could not send the bill on WhatsApp. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleClose = () => {
    if (!busy) onClose();
  };

  return (
    <ModalLayer isOpen={isOpen} onClose={handleClose} ariaLabel="Send bill on WhatsApp">
      <div className="w-full max-w-md rounded-card bg-surface shadow-modal border border-border-main overflow-hidden flex flex-col">
        <div className="px-5 py-3.5 border-b border-border-main flex items-start justify-between gap-3 bg-canvas">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-btn bg-emerald-50 text-emerald-600">
              <MessageCircle className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-text-main">
                Send Bill on WhatsApp{invoiceNumber ? ` #${invoiceNumber}` : ""}
              </h3>
              <p className="text-[11px] text-text-muted font-medium">
                {hasCustomerNumber
                  ? "Prefilled with the customer's number — edit it to reach someone else."
                  : "Enter the number that should receive this bill."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close WhatsApp send dialog"
            className="p-1 text-text-muted hover:text-text-main rounded-btn hover:bg-surface transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 bg-surface">
          <div>
            <label
              htmlFor="wa-dispatch-phone"
              className="block text-xs font-bold uppercase tracking-wider text-text-muted mb-1.5"
            >
              Send to mobile number
            </label>
            <input
              id="wa-dispatch-phone"
              ref={inputRef}
              type="tel"
              inputMode="tel"
              autoComplete="off"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="e.g. 98765 43210"
              className="w-full rounded-btn border border-border-main bg-surface px-3.5 py-2.5 text-base font-bold font-mono tracking-wide text-text-main focus:border-accent focus:ring-1 focus:ring-accent outline-none"
            />
            {hasCustomerNumber && !showsCustomerNumber && (
              <button
                type="button"
                onClick={() => {
                  setPhone((customerPhone || "").trim());
                  setError(null);
                  inputRef.current?.focus();
                }}
                className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-border-main bg-canvas px-2.5 py-1 text-[11px] font-semibold text-accent hover:bg-accent-soft cursor-pointer transition-colors"
              >
                Use customer's number (…{customerDigits.slice(-4)})
              </button>
            )}
            <p className="mt-2 text-[11px] text-text-muted">
              {valid
                ? "10-digit numbers get +91 automatically."
                : "At least 10 digits. 10-digit numbers get +91 automatically."}
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-btn border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
            >
              {error}
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-border-main bg-canvas flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={handleClose}
            disabled={busy}
            className="px-3.5 py-1.5 rounded-btn border border-border-main text-xs font-semibold text-text-muted hover:text-text-main hover:bg-surface cursor-pointer transition-colors disabled:opacity-50"
          >
            Cancel (Esc)
          </button>
          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={busy || !valid}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded-btn bg-emerald-600 hover:bg-emerald-700 text-xs font-bold text-white shadow-xs transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Send className={`h-4 w-4 ${busy ? "animate-pulse" : ""}`} />
            {busy ? "Sending..." : "Send on WhatsApp"}
          </button>
        </div>
      </div>
    </ModalLayer>
  );
};
