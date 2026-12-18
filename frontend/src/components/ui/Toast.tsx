import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle, type LucideIcon } from "lucide-react";
import { cx } from "./cx";

/**
 * Toasts: brief confirmations bottom-right, above the totals band. Errors stay
 * until dismissed; others go after 4 s (paused while hovered or focused).
 * Announced to screen readers through a polite / assertive live region.
 */
export type ToastTone = "ok" | "info" | "warn" | "danger";

export interface ToastItem {
  id: number;
  tone: ToastTone;
  title: string;
  description?: string;
  action?: { label: string; onClick: () => void };
  /** ms; 0 keeps it until dismissed. Default 4000, or 0 for "danger". */
  duration?: number;
}

const toneStyle: Record<ToastTone, { icon: LucideIcon; iconCls: string }> = {
  ok: { icon: CheckCircle2, iconCls: "text-ok" },
  info: { icon: Info, iconCls: "text-ink-2" },
  warn: { icon: AlertTriangle, iconCls: "text-warn" },
  danger: { icon: XCircle, iconCls: "text-danger" },
};

export const Toast: React.FC<{ toast: ToastItem; onDismiss: (id: number) => void }> = ({ toast, onDismiss }) => {
  const { icon: Icon, iconCls } = toneStyle[toast.tone];
  const duration = toast.duration ?? (toast.tone === "danger" ? 0 : 4000);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (!duration || paused) return;
    const t = window.setTimeout(() => onDismiss(toast.id), duration);
    return () => window.clearTimeout(t);
  }, [duration, paused, toast.id, onDismiss]);
  return (
    <div
      role={toast.tone === "danger" ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="pointer-events-auto flex w-[360px] max-w-full items-start gap-2.5 rounded border border-line bg-surface px-3 py-2.5 shadow-dropdown"
    >
      <Icon aria-hidden="true" className={cx("mt-0.5 h-4 w-4 shrink-0", iconCls)} />
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-medium text-ink">{toast.title}</p>
        {toast.description && <p className="mt-0.5 break-words text-xs text-ink-2">{toast.description}</p>}
        {toast.action && (
          <button
            type="button"
            onClick={() => {
              toast.action?.onClick();
              onDismiss(toast.id);
            }}
            className="ui-focus mt-1 rounded text-sm font-medium text-accent hover:underline"
          >
            {toast.action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => onDismiss(toast.id)}
        className="ui-focus -mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-3 hover:bg-surface-hover hover:text-ink"
      >
        <X aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};

export const ToastViewport: React.FC<{ toasts: ToastItem[]; onDismiss: (id: number) => void; className?: string }> = ({
  toasts,
  onDismiss,
  className,
}) => (
  <div
    aria-live="polite"
    className={cx("pointer-events-none fixed bottom-24 right-4 z-[70] flex flex-col items-end gap-2", className)}
  >
    {toasts.map((t) => (
      <Toast key={t.id} toast={t} onDismiss={onDismiss} />
    ))}
  </div>
);

type Notify = (toast: Omit<ToastItem, "id">) => number;
interface ToastApi {
  notify: Notify;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export const ToastProvider: React.FC<{ children: React.ReactNode; max?: number }> = ({ children, max = 4 }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const dismiss = useCallback((id: number) => setToasts((list) => list.filter((t) => t.id !== id)), []);
  const notify = useCallback<Notify>(
    (toast) => {
      const id = nextId.current++;
      setToasts((list) => [...list, { ...toast, id }].slice(-max));
      return id;
    },
    [max],
  );
  return (
    <ToastContext.Provider value={{ notify, dismiss }}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
};

/** notify({ tone, title, description }) from anywhere under ToastProvider. */
export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}

export default Toast;
