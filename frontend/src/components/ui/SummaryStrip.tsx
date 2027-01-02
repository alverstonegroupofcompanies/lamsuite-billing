import React from "react";
import { cx } from "./cx";

export interface SummaryItem {
  id: string;
  label: string;
  value: React.ReactNode;
  /** One short line under the value: a count, a period, what it means. */
  hint?: React.ReactNode;
  /** Status words are shown in the hint or value text; tone only tints, never alone. */
  tone?: "default" | "ok" | "warn" | "danger";
  onClick?: () => void;
  title?: string;
}

const toneText: Record<NonNullable<SummaryItem["tone"]>, string> = {
  default: "text-ink",
  ok: "text-ok",
  warn: "text-warn",
  danger: "text-danger",
};

/**
 * Working screens show their key figures as one quiet row of label/value pairs
 * instead of stat cards (Direction A). Amounts are right-aligned tabular figures.
 */
export const SummaryStrip: React.FC<{ items: SummaryItem[]; className?: string; ariaLabel?: string }> = ({
  items,
  className,
  ariaLabel = "Summary",
}) => (
  <dl
    aria-label={ariaLabel}
    className={cx(
      "flex flex-wrap items-stretch divide-x divide-line-soft rounded border border-line bg-surface",
      className,
    )}
  >
    {items.map((item) => {
      const body = (
        <>
          <dt className="text-xs text-ink-3">{item.label}</dt>
          <dd className={cx("text-base font-semibold tabular", toneText[item.tone ?? "default"])}>{item.value}</dd>
          {item.hint && <dd className="text-xs text-ink-3">{item.hint}</dd>}
        </>
      );
      return item.onClick ? (
        <button
          key={item.id}
          type="button"
          onClick={item.onClick}
          title={item.title}
          className="ui-focus flex min-w-[160px] flex-1 flex-wrap items-baseline gap-x-2 px-3 py-1.5 text-left hover:bg-surface-hover"
        >
          {body}
        </button>
      ) : (
        <div key={item.id} title={item.title} className="flex min-w-[160px] flex-1 flex-wrap items-baseline gap-x-2 px-3 py-1.5">
          {body}
        </div>
      );
    })}
  </dl>
);

export default SummaryStrip;
