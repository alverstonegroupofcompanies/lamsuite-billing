import React, { useId, useRef, useState } from "react";
import { cx } from "./cx";
import { Kbd } from "./Kbd";

/**
 * A short label shown on hover and on keyboard focus, after a 400 ms delay.
 * Never holds anything that is not also reachable another way: it repeats
 * the control's name and shortcut.
 */
export interface TooltipProps {
  label: string;
  shortcut?: string;
  side?: "top" | "bottom";
  children: React.ReactElement<React.HTMLAttributes<HTMLElement>>;
  className?: string;
}

export const Tooltip: React.FC<TooltipProps> = ({ label, shortcut, side = "top", children, className }) => {
  const id = useId();
  const [shown, setShown] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const show = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setShown(true), 400);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setShown(false);
  };
  const child = React.Children.only(children);
  return (
    <span
      className={cx("relative inline-flex", className)}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      onKeyDown={(e) => e.key === "Escape" && hide()}
    >
      {React.cloneElement(child, { "aria-describedby": shown ? id : undefined })}
      {shown && (
        <span
          id={id}
          role="tooltip"
          className={cx(
            "pointer-events-none absolute left-1/2 z-[60] flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded bg-ink px-2 py-1 text-xs text-surface shadow-dropdown",
            side === "top" ? "bottom-full mb-1.5" : "top-full mt-1.5",
          )}
        >
          {label}
          {shortcut && <Kbd keys={shortcut} tone="onAccent" />}
        </span>
      )}
    </span>
  );
};

export default Tooltip;
