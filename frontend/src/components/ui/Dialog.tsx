import React, { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import { ModalLayer } from "../../lib/modal/CentralModalManager";
import { cx } from "./cx";
import { Button } from "./Button";
import { Kbd } from "./Kbd";

/**
 * Dialog on top of the existing ModalLayer, which already gives:
 * focus trapped inside, Esc closes only the top dialog (shared Escape stack),
 * focus returns to the control that opened it, and stacking z-order.
 */

export type DialogSize = "sm" | "md" | "lg" | "xl" | "full";

const widths: Record<DialogSize, string> = {
  sm: "max-w-[400px]",
  md: "max-w-[560px]",
  lg: "max-w-[760px]",
  xl: "max-w-[1040px]",
  full: "max-w-none h-full",
};

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  /** Buttons, right-aligned. Put the primary action last. */
  footer?: React.ReactNode;
  /** Left side of the footer: hints or secondary info. */
  footerStart?: React.ReactNode;
  size?: DialogSize;
  /** Hide the close (X) button. Esc still closes unless the caller ignores onClose. */
  hideClose?: boolean;
  /** Focus this element when the dialog opens instead of the first field. */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  returnFocusTo?: HTMLElement | null;
  className?: string;
  bodyClassName?: string;
}

export const Dialog: React.FC<DialogProps> = ({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  footerStart,
  size = "md",
  hideClose = false,
  initialFocusRef,
  returnFocusTo,
  className,
  bodyClassName,
}) => {
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    if (!open || !initialFocusRef) return;
    // ModalLayer focuses the first control on a 0 ms timer; run after it.
    const t = window.setTimeout(() => initialFocusRef.current?.focus(), 10);
    return () => window.clearTimeout(t);
  }, [open, initialFocusRef]);

  return (
    <ModalLayer
      isOpen={open}
      onClose={onClose}
      returnFocusTo={returnFocusTo}
      ariaLabel={typeof title === "string" ? title : undefined}
      className="fixed inset-0 flex items-center justify-center bg-[rgba(21,26,34,0.45)] p-4 sm:p-6"
    >
      <section
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        className={cx(
          "flex max-h-full w-full flex-col overflow-hidden rounded border border-line bg-surface shadow-dialog",
          widths[size],
          className,
        )}
      >
        <header className="flex shrink-0 items-start gap-3 border-b border-line-soft px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-lg font-semibold text-ink">
              {title}
            </h2>
            {description && (
              <p id={descId} className="mt-0.5 text-sm text-ink-2">
                {description}
              </p>
            )}
          </div>
          {!hideClose && (
            <button
              type="button"
              data-modal-close
              aria-label="Close"
              title="Close (Esc)"
              onClick={onClose}
              className="ui-focus -mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded text-ink-2 hover:bg-surface-hover hover:text-ink"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          )}
        </header>
        {children !== undefined && (
          <div className={cx("min-h-0 flex-1 overflow-auto px-4 py-4", bodyClassName)}>{children}</div>
        )}
        {(footer || footerStart) && (
          <footer className="flex shrink-0 items-center gap-2 border-t border-line-soft bg-surface-subtle px-4 py-3">
            <div className="flex min-w-0 flex-1 items-center gap-3 text-xs text-ink-3">{footerStart}</div>
            {footer}
          </footer>
        )}
      </section>
    </ModalLayer>
  );
};

export interface ConfirmDialogProps {
  open: boolean;
  title: React.ReactNode;
  message?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** "danger" for deleting or discarding: the confirm button is red-outlined. */
  tone?: "default" | "danger";
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Replaces window.confirm. Enter confirms, Esc cancels. Focus starts on the
 * confirm button, except for "danger", where it starts on Cancel so a stray
 * Enter never deletes anything.
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "default",
  busy = false,
  onConfirm,
  onCancel,
}) => {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={title}
      size="sm"
      initialFocusRef={tone === "danger" ? cancelRef : confirmRef}
      footerStart={
        <span className="flex items-center gap-2">
          <Kbd keys="Enter" /> {tone === "danger" ? "on focused button" : confirmLabel}
          <Kbd keys="Esc" /> {cancelLabel}
        </span>
      }
      footer={
        <>
          <Button ref={cancelRef} onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button
            ref={confirmRef}
            variant={tone === "danger" ? "danger" : "primary"}
            icon={tone === "danger" ? AlertTriangle : undefined}
            loading={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {message && <div className="text-sm text-ink">{message}</div>}
    </Dialog>
  );
};

/* ---------- useConfirm(): a promise-based drop-in for window.confirm ---------- */

type ConfirmOptions = Omit<ConfirmDialogProps, "open" | "onConfirm" | "onCancel" | "busy">;
type ConfirmFn = (options: ConfirmOptions | string) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

export const ConfirmProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);

  const confirm = useCallback<ConfirmFn>((options) => {
    const opts: ConfirmOptions = typeof options === "string" ? { title: options } : options;
    return new Promise<boolean>((resolve) => setState({ ...opts, resolve }));
  }, []);

  const settle = (value: boolean) => {
    state?.resolve(value);
    setState(null);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {state && (
        <ConfirmDialog
          open
          title={state.title}
          message={state.message}
          confirmLabel={state.confirmLabel}
          cancelLabel={state.cancelLabel}
          tone={state.tone}
          onConfirm={() => settle(true)}
          onCancel={() => settle(false)}
        />
      )}
    </ConfirmContext.Provider>
  );
};

/** Returns confirm(options) → Promise<boolean>. Falls back to window.confirm outside a provider. */
export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  return (
    ctx ??
    ((options) => {
      const o = typeof options === "string" ? { title: options } : options;
      const text = [o.title, o.message].filter((x) => typeof x === "string").join("\n\n");
      return Promise.resolve(window.confirm(text));
    })
  );
}

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  side?: "right" | "left";
  /** Width in px. Default 420. Capped to the window width. */
  width?: number;
}

/** A side panel for details and secondary tasks. Same focus and Esc rules as Dialog. */
export const Drawer: React.FC<DrawerProps> = ({ open, onClose, title, children, footer, side = "right", width = 420 }) => {
  const titleId = useId();
  return (
    <ModalLayer
      isOpen={open}
      onClose={onClose}
      ariaLabel={typeof title === "string" ? title : undefined}
      className={cx("fixed inset-0 flex bg-[rgba(21,26,34,0.35)]", side === "right" ? "justify-end" : "justify-start")}
    >
      <section
        aria-labelledby={titleId}
        style={{ width, maxWidth: "100%" }}
        className={cx(
          "flex h-full flex-col bg-surface shadow-dialog",
          side === "right" ? "border-l border-line" : "border-r border-line",
        )}
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-line-soft px-4 py-3">
          <h2 id={titleId} className="min-w-0 flex-1 truncate text-lg font-semibold text-ink">
            {title}
          </h2>
          <button
            type="button"
            data-modal-close
            aria-label="Close"
            title="Close (Esc)"
            onClick={onClose}
            className="ui-focus flex h-8 w-8 items-center justify-center rounded text-ink-2 hover:bg-surface-hover hover:text-ink"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-auto px-4 py-4">{children}</div>
        {footer && (
          <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line-soft bg-surface-subtle px-4 py-3">
            {footer}
          </footer>
        )}
      </section>
    </ModalLayer>
  );
};

export default Dialog;
