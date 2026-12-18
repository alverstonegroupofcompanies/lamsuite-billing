import React, { useId } from "react";
import { AlertCircle } from "lucide-react";
import { cx } from "./cx";
import { Kbd } from "./Kbd";

/**
 * Label, hint and error around one control. The control receives the ids it
 * needs through a render prop, so labels and errors are always wired:
 *
 *   <Field label="Mobile" shortcut="Alt+M" error={err}>
 *     {(p) => <Input {...p} value={mobile} onChange={…} />}
 *   </Field>
 */
export interface FieldControlProps {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  "aria-required"?: boolean;
}

export interface FieldProps {
  label: React.ReactNode;
  children: (props: FieldControlProps) => React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  required?: boolean;
  shortcut?: string;
  /** "top" stacks the label; "left" puts it beside the control (dense bars). */
  layout?: "top" | "left";
  /** Hide the label visually but keep it for screen readers. */
  hideLabel?: boolean;
  id?: string;
  className?: string;
}

export const Field: React.FC<FieldProps> = ({
  label,
  children,
  hint,
  error,
  required,
  shortcut,
  layout = "top",
  hideLabel = false,
  id: idProp,
  className,
}) => {
  const auto = useId();
  const id = idProp ?? `f${auto.replace(/:/g, "")}`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(" ") || undefined;

  return (
    <div className={cx(layout === "left" ? "flex items-center gap-2" : "flex flex-col gap-1", className)}>
      <label
        htmlFor={id}
        className={cx(
          "flex items-center gap-1.5 text-xs font-medium text-ink-2",
          layout === "left" && "shrink-0",
          hideLabel && "sr-only",
        )}
      >
        <span>
          {label}
          {required && (
            <span className="text-danger" aria-hidden="true">
              {" "}*
            </span>
          )}
        </span>
        {shortcut && <Kbd keys={shortcut} />}
      </label>
      <div className="min-w-0 flex-1">
        {children({
          id,
          "aria-describedby": describedBy,
          "aria-invalid": error ? true : undefined,
          "aria-required": required || undefined,
        })}
        {error && (
          <p id={errorId} className="mt-1 flex items-center gap-1 text-xs text-danger">
            <AlertCircle aria-hidden="true" className="h-3 w-3 shrink-0" />
            <span>{error}</span>
          </p>
        )}
        {hint && !error && (
          <p id={hintId} className="mt-1 text-xs text-ink-3">
            {hint}
          </p>
        )}
      </div>
    </div>
  );
};

export default Field;
