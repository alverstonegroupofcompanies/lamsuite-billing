import React, { useEffect, useState } from "react";
import { AlertCircle, KeyRound, Lock, ShieldCheck } from "lucide-react";
import { ModalLayer } from "../lib/modal/CentralModalManager";
import {
  invoiceApprovalService,
  type InvoiceApprovalAction,
  type InvoiceApprovalGrant,
  type InvoiceApprovalMode,
} from "../lib/billing/invoiceApprovalService";
import type { InvoiceRecord } from "../lib/billing/invoiceManagementService";
import { storeRegistryService } from "../lib/auth/storeRegistryService";
import { counterSessionService } from "../lib/auth/counterSessionService";

export interface InvoiceApprovalDialogProps {
  isOpen: boolean;
  action: InvoiceApprovalAction;
  invoice: InvoiceRecord | null;
  onClose: () => void;
  /** False when the owner switched approval off for this counter: only the reason is asked. */
  approverRequired?: boolean;
  onApproved: (grant: InvoiceApprovalGrant | null, reason: string) => void | Promise<void>;
}

/**
 * Shared approval gate for privileged invoice operations. The server verifies
 * the approving manager's own credentials or an admin-issued one-time PIN; no
 * PIN is ever hardcoded or stored on the terminal.
 */
export const InvoiceApprovalDialog: React.FC<InvoiceApprovalDialogProps> = ({
  isOpen,
  action,
  invoice,
  onClose,
  onApproved,
  approverRequired = true,
}) => {
  const [mode, setMode] = useState<InvoiceApprovalMode>("manager");
  const [identifier, setIdentifier] = useState("");
  const [secret, setSecret] = useState("");
  const [staffUserId, setStaffUserId] = useState("");
  const [oneTimePin, setOneTimePin] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setMode("manager");
    setIdentifier("");
    setSecret("");
    setStaffUserId("");
    setOneTimePin("");
    setReason("");
    setError("");
    setIsSubmitting(false);
  }, [isOpen, invoice?.id, action]);

  const isCancel = action === "cancel";
  const title = !approverRequired
    ? "Cancel Invoice"
    : isCancel ? "Authorize Invoice Cancellation" : "Authorize Invoice Edit";

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!invoice || isSubmitting) return;

    if (isCancel && !reason.trim()) {
      setError("A cancellation reason is mandatory.");
      return;
    }

    if (!approverRequired) {
      setIsSubmitting(true);
      try {
        await onApproved(null, reason.trim());
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    // B8b: the request comes from this counter; the approver is the person whose
    // PIN or one-time code is entered below.
    const counterDocument = counterSessionService.state();
    const activeStore = storeRegistryService.getActiveStore();
    const storeId = String(activeStore?.id || counterDocument.storeId || "");
    if (!storeId) {
      setError("No active store. Select a store before requesting approval.");
      return;
    }
    const counterCode = activeStore?.counter_code || counterDocument.counterCode || "C01";
    const requestedBy = counterDocument.counterName || counterCode;

    setError("");
    setIsSubmitting(true);
    try {
      const result =
        mode === "manager"
          ? await invoiceApprovalService.verifyManager({
              storeId,
              invoiceId: invoice.id,
              action,
              identifier,
              secret,
              requestedBy,
              counterCode,
              reason: reason.trim() || undefined,
            })
          : await invoiceApprovalService.verifyOneTimePin({
              storeId,
              invoiceId: invoice.id,
              action,
              userId: staffUserId.trim(),
              pin: oneTimePin,
              counterCode,
              reason: reason.trim() || undefined,
            });

      if (!result.success || !result.grant) {
        setError(result.error || "Approval failed.");
        return;
      }

      invoiceApprovalService.saveGrant(invoice.id, result.grant);
      await onApproved(result.grant, reason.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Approval failed.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <ModalLayer
      isOpen={isOpen && Boolean(invoice)}
      onClose={onClose}
      ariaLabel={title}
      className="fixed inset-0 flex items-center justify-center bg-scrim p-4 font-sans"
    >
      <form data-enter-last="submit"
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded border border-line bg-surface p-5 shadow-dialog space-y-3.5"
      >
        <div className="flex items-center gap-2 text-warn">
          <Lock className="h-5 w-5" />
          <div>
            <h3 className="font-semibold text-ink text-sm">{title}</h3>
            <p className="text-xs text-ink-2 font-mono">
              {invoice?.invoice_number}
            </p>
          </div>
        </div>

        <p className="text-xs text-ink-2">
          {!approverRequired
            ? "Cancelling restores stock and reverses payments."
            : isCancel
            ? "Cancelling restores stock and reverses payments. Manager credentials or an admin-issued one-time PIN are required."
            : "Editing a saved invoice requires manager verification. The approving manager is recorded in the audit trail."}
        </p>

        {approverRequired && (
          <>
            <div className="grid grid-cols-2 gap-1.5 rounded bg-surface-subtle p-1">
              <button
                type="button"
                onClick={() => {
                  setMode("manager");
                  setError("");
                }}
                className={`flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  mode === "manager"
                    ? "bg-surface text-ink shadow-2xs"
                    : "text-ink-2 hover:text-ink"
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>Manager credentials</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("one_time_pin");
                  setError("");
                }}
                className={`flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  mode === "one_time_pin"
                    ? "bg-surface text-ink shadow-2xs"
                    : "text-ink-2 hover:text-ink"
                }`}
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>One-time PIN</span>
              </button>
            </div>

            {mode === "manager" ? (
              <>
                <div>
                  <label
                    htmlFor="invoice-approval-identifier"
                    className="text-xs font-semibold text-ink-2 block mb-1"
                  >
                    Manager Username or Email
                  </label>
                  <input
                    id="invoice-approval-identifier"
                    type="text"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="manager"
                    autoComplete="username"
                    className="w-full rounded border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="invoice-approval-secret"
                    className="text-xs font-semibold text-ink-2 block mb-1"
                  >
                    Manager Password or PIN
                  </label>
                  <input
                    id="invoice-approval-secret"
                    type="password"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder="Enter your own password or PIN"
                    autoComplete="current-password"
                    className="w-full rounded border border-line bg-surface px-3 py-2 text-xs font-mono tracking-widest text-ink focus:border-accent focus:outline-none"
                  />
                </div>
              </>
            ) : (
              <>
                <div>
                  <label
                    htmlFor="invoice-approval-staff-user"
                    className="text-xs font-semibold text-ink-2 block mb-1"
                  >
                    Staff Username, Email or ID the PIN was issued for
                  </label>
                  <input
                    id="invoice-approval-staff-user"
                    type="text"
                    value={staffUserId}
                    onChange={(e) => setStaffUserId(e.target.value)}
                    placeholder="manager1 or manager@store.com"
                    className="w-full rounded border border-line bg-surface px-3 py-2 text-xs font-mono text-ink focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="invoice-approval-one-time-pin"
                    className="text-xs font-semibold text-ink-2 block mb-1"
                  >
                    One-time PIN
                  </label>
                  <input
                    id="invoice-approval-one-time-pin"
                    type="password"
                    inputMode="numeric"
                    value={oneTimePin}
                    onChange={(e) => setOneTimePin(e.target.value)}
                    placeholder="6-digit PIN"
                    className="w-full rounded border border-line bg-surface px-3 py-2 text-center text-sm font-mono tracking-[0.35em] text-ink focus:border-accent focus:outline-none"
                  />
                </div>
                <p className="text-xs leading-relaxed text-ink-2">
                  An administrator issues this PIN from Admin Panel → Transactions → Allow edit. It is shown
                  once, is bound to this invoice and user, and expires in minutes.
                </p>
              </>
            )}
          </>
        )}

        <div>
          <label
            htmlFor="invoice-approval-reason"
            className="text-xs font-semibold text-ink-2 block mb-1"
          >
            {isCancel ? "Cancellation Reason (mandatory)" : "Reason (optional)"}
          </label>
          <input
            id="invoice-approval-reason"
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={isCancel ? "e.g., Customer returned items, Billing mistake..." : "Why is this bill being revised?"}
            className="w-full rounded border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
          />
        </div>

        {error && (
          <div className="flex items-start gap-1.5 rounded border border-danger-line bg-danger-bg p-2 text-xs font-semibold text-danger">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-line px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover cursor-pointer"
          >
            {approverRequired ? "Cancel" : "Keep Bill"}
          </button>
          <button
            type="submit"
            disabled={isSubmitting}
            className={`rounded px-4 py-1.5 text-xs font-semibold text-accent-ink transition-colors cursor-pointer disabled:opacity-50 ${
              isCancel
                ? "bg-danger hover:bg-danger"
                : "bg-accent hover:bg-accent-hover"
            }`}
          >
            {!approverRequired
              ? isSubmitting ? "Cancelling..." : "Cancel Bill"
              : isSubmitting ? "Verifying..." : isCancel ? "Authorize Cancellation" : "Authorize Edit"}
          </button>
        </div>
      </form>
    </ModalLayer>
  );
};
