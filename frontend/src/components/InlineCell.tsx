import React, { useEffect, useState } from "react";
import { moveGridCell } from "../lib/billing/gridArrowNav";

interface InlineCellProps {
  value: string;
  onCommit: (text: string) => void;
  label: string;
  className?: string;
  inputMode?: "text" | "decimal" | "numeric";
  /** Arrow up/down change the number by one. */
  stepper?: boolean;
  onFocus?: () => void;
  onEnter?: () => void;
  /** Enter walking a line passes over this box. */
  skipOnEnter?: boolean;
}

/**
 * A value typed straight into a billing line. Enter or leaving the box saves it, Esc
 * puts the old value back. Those keys stop here so the grid does not also act on them.
 */
export const InlineCell: React.FC<InlineCellProps> = ({
  value,
  onCommit,
  label,
  className = "w-20",
  inputMode = "text",
  stepper = false,
  onFocus,
  onEnter,
  skipOnEnter = false,
}) => {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);

  const commit = () => {
    const typed = text.trim();
    // A refused entry leaves `value` as it was, so the box shows the old value again.
    setText(value);
    if (typed && typed !== value) onCommit(typed);
  };

  return (
    <input
      type="text"
      data-enter-skip={skipOnEnter ? "" : undefined}
      inputMode={inputMode}
      value={text}
      aria-label={label}
      title={label}
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => {
        e.target.select();
        onFocus?.();
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        // Modified keys are billing shortcuts and pass through.
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          // Leaving the box is what saves: go on to the next one, or to the screen's action.
          const box = e.currentTarget;
          if (onEnter) {
            box.blur();
            onEnter();
          } else if (!moveGridCell(box, 1)) {
            box.blur();
          }
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setText(value);
        } else if (stepper && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
          e.preventDefault();
          e.stopPropagation();
          const next = Math.max(0, (parseFloat(text) || 0) + (e.key === "ArrowUp" ? 1 : -1));
          setText(next.toFixed(2));
          onCommit(next.toFixed(2));
        } else if (e.key !== "Tab" && !/^F\d+$/.test(e.key)) {
          e.stopPropagation();
        }
      }}
      className={`rounded border border-line bg-surface px-1.5 py-1 text-xs font-mono font-semibold text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent ${className}`}
    />
  );
};
