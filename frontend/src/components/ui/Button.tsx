import React from "react";
import type { LucideIcon } from "lucide-react";
import { cx } from "./cx";
import { Kbd } from "./Kbd";
import { Spinner } from "./Spinner";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: LucideIcon;
  /** Shortcut hint shown inside the button, e.g. "F12". */
  shortcut?: string;
  /** Shows a spinner, disables the button and sets aria-busy. */
  loading?: boolean;
  /** Stretch to the container width. */
  block?: boolean;
}

const base =
  "inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded border font-medium " +
  "ui-focus transition-colors duration-100 disabled:cursor-not-allowed";

const variants: Record<ButtonVariant, string> = {
  primary:
    "border-accent bg-accent text-accent-ink hover:border-accent-hover hover:bg-accent-hover " +
    "disabled:border-line disabled:bg-surface-hover disabled:text-ink-disabled",
  secondary:
    "border-line bg-surface text-ink hover:bg-surface-hover " +
    "disabled:bg-surface-subtle disabled:text-ink-disabled",
  ghost:
    "border-transparent bg-transparent text-ink-2 hover:bg-surface-hover hover:text-ink " +
    "disabled:text-ink-disabled disabled:hover:bg-transparent",
  danger:
    "border-danger bg-surface text-danger hover:bg-danger-bg " +
    "disabled:border-line disabled:bg-surface-subtle disabled:text-ink-disabled",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-7 px-2 text-sm",
  md: "h-8 px-3 text-sm",
  lg: "h-10 px-4 text-base",
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "md",
    icon: Icon,
    shortcut,
    loading = false,
    block = false,
    disabled,
    className,
    children,
    type = "button",
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-enter-primary={variant === "primary" ? "" : undefined}
      aria-keyshortcuts={shortcut}
      className={cx(base, variants[variant], sizes[size], block && "w-full", className)}
      {...rest}
    >
      {loading ? <Spinner /> : Icon ? <Icon aria-hidden="true" className="h-4 w-4 shrink-0" /> : null}
      {children !== undefined && children !== null && <span className="truncate">{children}</span>}
      {shortcut && <Kbd keys={shortcut} tone={variant === "primary" && !disabled ? "onAccent" : "default"} />}
    </button>
  );
});

export interface IconButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: LucideIcon;
  /** Required: the accessible name and tooltip. */
  label: string;
  shortcut?: string;
  size?: "sm" | "md";
  variant?: "ghost" | "secondary";
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon: Icon, label, shortcut, size = "md", variant = "ghost", className, type = "button", title, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      aria-keyshortcuts={shortcut}
      title={title ?? (shortcut ? `${label} (${shortcut})` : label)}
      className={cx(
        base,
        variants[variant],
        size === "sm" ? "h-7 w-7" : "h-8 w-8",
        "px-0",
        className,
      )}
      {...rest}
    >
      <Icon aria-hidden="true" className="h-4 w-4" />
    </button>
  );
});

export default Button;
