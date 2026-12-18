import React from "react";
import { AlertTriangle, CheckCircle2, Circle, Info, XCircle, type LucideIcon } from "lucide-react";
import { cx } from "./cx";

export type StatusTone = "ok" | "warn" | "danger" | "neutral" | "info";

const tones: Record<StatusTone, { cls: string; icon: LucideIcon }> = {
  ok: { cls: "border-ok-line bg-ok-bg text-ok", icon: CheckCircle2 },
  warn: { cls: "border-warn-line bg-warn-bg text-warn", icon: AlertTriangle },
  danger: { cls: "border-danger-line bg-danger-bg text-danger", icon: XCircle },
  neutral: { cls: "border-line bg-surface-subtle text-ink-2", icon: Circle },
  info: { cls: "border-line bg-surface-subtle text-ink-2", icon: Info },
};

/**
 * Status is never colour alone: every tag has an icon and a word.
 * Green, amber and red are used for status and nothing else.
 */
export interface StatusTagProps {
  tone: StatusTone;
  children: React.ReactNode;
  /** Replace the tone's default icon. */
  icon?: LucideIcon;
  className?: string;
}

export const StatusTag: React.FC<StatusTagProps> = ({ tone, children, icon, className }) => {
  const { cls, icon: DefaultIcon } = tones[tone];
  const Icon = icon ?? DefaultIcon;
  return (
    <span
      className={cx(
        "inline-flex h-5 max-w-full shrink-0 items-center gap-1 whitespace-nowrap rounded border px-1.5 text-xs font-medium",
        cls,
        className,
      )}
    >
      <Icon aria-hidden="true" className="h-3 w-3 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
};

export default StatusTag;
