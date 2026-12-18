import React, { useId } from "react";
import { Check, Minus } from "lucide-react";
import { cx } from "./cx";

/**
 * Checkbox, radio and switch drawn by the app, so they look the same on
 * Windows, macOS and Linux. The real <input> stays in the DOM (visually
 * hidden) for keyboard, forms and screen readers.
 */

interface ChoiceBase extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  label?: React.ReactNode;
  description?: React.ReactNode;
}

const hidden = "peer absolute h-px w-px overflow-hidden opacity-0";
const ringOnFocus =
  "peer-focus:shadow-focus peer-disabled:cursor-not-allowed peer-disabled:opacity-50";

function Wrapper({
  id,
  label,
  description,
  disabled,
  children,
  className,
}: {
  id: string;
  label?: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label
      htmlFor={id}
      className={cx(
        "relative inline-flex items-start gap-2 text-sm text-ink",
        disabled ? "cursor-not-allowed text-ink-disabled" : "cursor-pointer",
        className,
      )}
    >
      {children}
      {(label || description) && (
        <span className="flex min-w-0 flex-col">
          {label && <span className="leading-5">{label}</span>}
          {description && <span className="text-xs text-ink-3">{description}</span>}
        </span>
      )}
    </label>
  );
}

export interface CheckboxProps extends ChoiceBase {
  indeterminate?: boolean;
}

export const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, description, indeterminate = false, className, id: idProp, disabled, checked, ...rest },
  ref,
) {
  const auto = useId();
  const id = idProp ?? auto;
  const innerRef = React.useRef<HTMLInputElement | null>(null);
  React.useEffect(() => {
    if (innerRef.current) innerRef.current.indeterminate = indeterminate;
  }, [indeterminate]);
  const on = indeterminate || Boolean(checked);
  return (
    <Wrapper id={id} label={label} description={description} disabled={disabled} className={className}>
      <input
        ref={(node) => {
          innerRef.current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) ref.current = node;
        }}
        id={id}
        type="checkbox"
        disabled={disabled}
        checked={checked}
        aria-checked={indeterminate ? "mixed" : undefined}
        className={hidden}
        {...rest}
      />
      <span
        aria-hidden="true"
        className={cx(
          "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors duration-100",
          on ? "border-accent bg-accent text-accent-ink" : "border-ink-3 bg-surface",
          ringOnFocus,
        )}
      >
        {indeterminate ? <Minus className="h-3 w-3" strokeWidth={3} /> : checked ? <Check className="h-3 w-3" strokeWidth={3} /> : null}
      </span>
    </Wrapper>
  );
});

export interface RadioProps extends ChoiceBase {}

export const Radio = React.forwardRef<HTMLInputElement, RadioProps>(function Radio(
  { label, description, className, id: idProp, disabled, checked, ...rest },
  ref,
) {
  const auto = useId();
  const id = idProp ?? auto;
  return (
    <Wrapper id={id} label={label} description={description} disabled={disabled} className={className}>
      <input ref={ref} id={id} type="radio" disabled={disabled} checked={checked} className={hidden} {...rest} />
      <span
        aria-hidden="true"
        className={cx(
          "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border bg-surface transition-colors duration-100",
          checked ? "border-accent" : "border-ink-3",
          ringOnFocus,
        )}
      >
        {checked && <span className="h-2 w-2 rounded-full bg-accent" />}
      </span>
    </Wrapper>
  );
});

export interface RadioGroupProps<T extends string> {
  name: string;
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: React.ReactNode; description?: React.ReactNode; disabled?: boolean }>;
  label: string;
  direction?: "row" | "column";
  className?: string;
}

export function RadioGroup<T extends string>({
  name,
  value,
  onChange,
  options,
  label,
  direction = "column",
  className,
}: RadioGroupProps<T>) {
  return (
    <fieldset className={cx("min-w-0", className)}>
      <legend className="mb-1 text-xs font-medium text-ink-2">{label}</legend>
      <div className={cx("flex gap-3", direction === "column" ? "flex-col gap-2" : "flex-row flex-wrap")}>
        {options.map((o) => (
          <Radio
            key={o.value}
            name={name}
            value={o.value}
            checked={value === o.value}
            disabled={o.disabled}
            label={o.label}
            description={o.description}
            onChange={() => onChange(o.value)}
          />
        ))}
      </div>
    </fieldset>
  );
}

export interface SwitchProps extends ChoiceBase {}

/** An on/off setting that applies at once. Uses role="switch". */
export const Switch = React.forwardRef<HTMLInputElement, SwitchProps>(function Switch(
  { label, description, className, id: idProp, disabled, checked, ...rest },
  ref,
) {
  const auto = useId();
  const id = idProp ?? auto;
  return (
    <Wrapper id={id} label={label} description={description} disabled={disabled} className={className}>
      <input
        ref={ref}
        id={id}
        type="checkbox"
        role="switch"
        disabled={disabled}
        checked={checked}
        aria-checked={Boolean(checked)}
        className={hidden}
        {...rest}
      />
      <span
        aria-hidden="true"
        className={cx(
          "relative mt-0.5 inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors duration-100",
          checked ? "border-accent bg-accent" : "border-ink-3 bg-surface-hover",
          ringOnFocus,
        )}
      >
        <span
          className={cx(
            "absolute h-3 w-3 rounded-full transition-transform duration-100",
            checked ? "translate-x-[13px] bg-surface" : "translate-x-[1px] bg-ink-3",
          )}
        />
      </span>
      {/* Status is not colour alone: the state is also written out. */}
      <span className="sr-only">{checked ? "On" : "Off"}</span>
    </Wrapper>
  );
});
