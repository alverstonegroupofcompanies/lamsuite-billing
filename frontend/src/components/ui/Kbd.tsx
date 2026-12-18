import React from "react";
import { cx } from "./cx";

/**
 * A key or chord hint, e.g. <Kbd keys="Alt+H" />. Reads as plain text to
 * screen readers ("Alt+H"); the visual splits the chord into key caps.
 */
export interface KbdProps {
  keys: string;
  /** "onAccent" for hints placed on a primary button. */
  tone?: "default" | "onAccent";
  className?: string;
}

function splitChord(keys: string): string[] {
  // "Ctrl++" keeps the plus key; "Alt+Shift+I" splits on single plus signs.
  return keys.split(/\+(?!$)/).filter(Boolean);
}

export const Kbd: React.FC<KbdProps> = ({ keys, tone = "default", className }) => {
  const parts = splitChord(keys);
  return (
    <kbd
      aria-label={keys}
      className={cx("inline-flex shrink-0 items-center gap-0.5 font-sans text-xs font-medium not-italic", className)}
    >
      {parts.map((part, i) => (
        <span
          key={`${part}-${i}`}
          aria-hidden="true"
          className={cx(
            "inline-flex h-5 min-w-[20px] items-center justify-center rounded border px-1 leading-none",
            tone === "onAccent"
              ? "border-white/40 text-accent-ink"
              : "border-line bg-surface-subtle text-ink-2",
          )}
        >
          {part}
        </span>
      ))}
    </kbd>
  );
};

export default Kbd;
