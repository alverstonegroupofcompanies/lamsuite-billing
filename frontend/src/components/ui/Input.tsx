import React, { useState } from "react";
import type { LucideIcon } from "lucide-react";
import { cx } from "./cx";
import { formatIndian, parseIndian } from "./format";

export const fieldBase =
  "ui-field block w-full rounded border border-line bg-surface text-ink placeholder:text-ink-3 " +
  "transition-colors duration-100 disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-ink-disabled " +
  "read-only:bg-surface-subtle aria-[invalid=true]:border-danger";

export const fieldSizes = {
  sm: "h-7 px-2 text-sm",
  md: "h-8 px-2.5 text-sm",
  lg: "h-10 px-3 text-base",
} as const;

export interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "size"> {
  size?: keyof typeof fieldSizes;
  /** Icon at the start of the field (search, phone…). */
  icon?: LucideIcon;
  /** Text or element at the end of the field (unit, shortcut…). */
  suffix?: React.ReactNode;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(function Input(
  { size = "md", icon: Icon, suffix, className, type = "text", ...rest },
  ref,
) {
  if (!Icon && !suffix) {
    return (
      <input
        ref={ref}
        type={type}
        autoComplete="off"
        spellCheck={false}
        className={cx(fieldBase, fieldSizes[size], className)}
        {...rest}
      />
    );
  }
  return (
    <div className={cx("relative flex items-center", className)}>
      {Icon && <Icon aria-hidden="true" className="pointer-events-none absolute left-2.5 h-4 w-4 text-ink-3" />}
      <input
        ref={ref}
        type={type}
        autoComplete="off"
        spellCheck={false}
        className={cx(fieldBase, fieldSizes[size], Icon && "pl-8", suffix && "pr-16")}
        {...rest}
      />
      {suffix && (
        <span className="pointer-events-none absolute right-2 flex items-center gap-1 text-xs text-ink-3">{suffix}</span>
      )}
    </div>
  );
});

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { className, rows = 3, ...rest },
  ref,
) {
  return (
    <textarea
      ref={ref}
      rows={rows}
      spellCheck={false}
      className={cx(fieldBase, "min-h-[64px] resize-y px-2.5 py-1.5 text-sm", className)}
      {...rest}
    />
  );
});

export interface NumberInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "size" | "value" | "onChange" | "type"> {
  value: number | null;
  onValueChange: (value: number | null) => void;
  /** Digits after the point when not editing. Default 2. */
  decimals?: number;
  /** Show Indian grouping (1,23,456.00) when not editing. Default true. */
  grouped?: boolean;
  min?: number;
  max?: number;
  size?: keyof typeof fieldSizes;
  /** "₹" or a unit, shown before the number. */
  prefix?: string;
}

/**
 * A right-aligned number field. Shows 1,23,456.00 at rest and the plain number
 * while editing, so typing never fights the separators. Display only: the
 * value it reports is exactly what was typed, without rounding.
 */
export const NumberInput = React.forwardRef<HTMLInputElement, NumberInputProps>(function NumberInput(
  { value, onValueChange, decimals = 2, grouped = true, min, max, size = "md", prefix, className, onFocus, onBlur, ...rest },
  ref,
) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const display =
    value === null || value === undefined
      ? ""
      : grouped
        ? formatIndian(value, { decimals, typographicMinus: false })
        : value.toFixed(decimals);

  return (
    <div className={cx("relative flex items-center", className)}>
      {prefix && <span className="pointer-events-none absolute left-2.5 text-sm text-ink-3">{prefix}</span>}
      <input
        ref={ref}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        value={editing ? draft : display}
        onFocus={(e) => {
          setEditing(true);
          setDraft(value === null || value === undefined ? "" : String(value));
          const el = e.currentTarget;
          // Select after React re-renders the plain number. Only while still
          // focused: in Chromium, select() on a blurred input steals focus back,
          // which a fast Tab (or a scanner's suffix key) would trigger.
          window.setTimeout(() => {
            if (document.activeElement === el) el.select();
          }, 0);
          onFocus?.(e);
        }}
        onChange={(e) => {
          const text = e.target.value;
          if (!/^-?[\d,]*\.?\d*$/.test(text)) return;
          setDraft(text);
          onValueChange(parseIndian(text));
        }}
        onBlur={(e) => {
          setEditing(false);
          let n = parseIndian(draft);
          if (n !== null && min !== undefined && n < min) n = min;
          if (n !== null && max !== undefined && n > max) n = max;
          if (n !== value) onValueChange(n);
          onBlur?.(e);
        }}
        className={cx(fieldBase, fieldSizes[size], "text-right tabular", prefix && "pl-6")}
        {...rest}
      />
    </div>
  );
});

export default Input;
