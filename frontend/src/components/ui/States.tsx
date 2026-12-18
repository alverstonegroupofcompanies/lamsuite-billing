import React from "react";
import { AlertTriangle, Inbox, RotateCw, WifiOff, type LucideIcon } from "lucide-react";
import { cx } from "./cx";
import { Button } from "./Button";
import { Spinner } from "./Spinner";

/**
 * Empty, error, loading and offline states. Plain text and one action; no
 * illustrations. An empty screen says what to do next.
 */

export interface EmptyStateProps {
  title: string;
  description?: React.ReactNode;
  icon?: LucideIcon;
  action?: React.ReactNode;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({ title, description, icon: Icon = Inbox, action, className }) => (
  <div className={cx("flex flex-col items-center justify-center gap-2 px-6 py-10 text-center", className)}>
    <Icon aria-hidden="true" className="h-5 w-5 text-ink-3" />
    <p className="text-base font-medium text-ink">{title}</p>
    {description && <p className="max-w-[420px] text-sm text-ink-2">{description}</p>}
    {action && <div className="mt-2">{action}</div>}
  </div>
);

export interface ErrorStateProps {
  title: string;
  /** What went wrong and how to fix it. */
  description?: React.ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

export const ErrorState: React.FC<ErrorStateProps> = ({ title, description, onRetry, retryLabel = "Try again", className }) => (
  <div role="alert" className={cx("flex flex-col items-center justify-center gap-2 px-6 py-10 text-center", className)}>
    <AlertTriangle aria-hidden="true" className="h-5 w-5 text-danger" />
    <p className="text-base font-medium text-ink">{title}</p>
    {description && <p className="max-w-[420px] text-sm text-ink-2">{description}</p>}
    {onRetry && (
      <Button className="mt-2" icon={RotateCw} onClick={onRetry}>
        {retryLabel}
      </Button>
    )}
  </div>
);

export interface LoadingStateProps {
  label?: string;
  className?: string;
  /** Inline variant: a single row instead of a centred block. */
  inline?: boolean;
}

export const LoadingState: React.FC<LoadingStateProps> = ({ label = "Loading…", className, inline = false }) => (
  <div
    role="status"
    aria-live="polite"
    className={cx(
      "flex items-center gap-2 text-sm text-ink-2",
      inline ? "py-1" : "justify-center px-6 py-10",
      className,
    )}
  >
    <Spinner />
    <span>{label}</span>
  </div>
);

export type BannerTone = "info" | "warn" | "danger" | "ok";

export interface BannerProps {
  tone?: BannerTone;
  icon?: LucideIcon;
  title: React.ReactNode;
  children?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}

const bannerTones: Record<BannerTone, string> = {
  info: "border-line bg-surface-subtle text-ink",
  ok: "border-ok-line bg-ok-bg text-ok",
  warn: "border-warn-line bg-warn-bg text-warn",
  danger: "border-danger-line bg-danger-bg text-danger",
};

/** A full-width strip for page-level conditions (offline, store disabled…). */
export const Banner: React.FC<BannerProps> = ({ tone = "info", icon: Icon, title, children, action, className }) => (
  <div
    role={tone === "danger" || tone === "warn" ? "alert" : "status"}
    className={cx("flex items-center gap-3 border-b px-4 py-2 text-sm", bannerTones[tone], className)}
  >
    {Icon && <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />}
    <div className="min-w-0 flex-1">
      <span className="font-medium">{title}</span>
      {children && <span className="ml-2 text-ink-2">{children}</span>}
    </div>
    {action}
  </div>
);

export interface OfflineBannerProps {
  /** Seconds until the next automatic retry, if known. */
  retryInSeconds?: number;
  onRetry?: () => void;
  className?: string;
}

export const OfflineBanner: React.FC<OfflineBannerProps> = ({ retryInSeconds, onRetry, className }) => (
  <Banner
    tone="warn"
    icon={WifiOff}
    title="Not connected to the server"
    action={
      onRetry ? (
        <Button size="sm" icon={RotateCw} onClick={onRetry}>
          Retry now
        </Button>
      ) : undefined
    }
    className={className}
  >
    {retryInSeconds !== undefined
      ? `Billing that needs the server is paused. Retrying in ${retryInSeconds} s.`
      : "Billing that needs the server is paused until the connection is back."}
  </Banner>
);
