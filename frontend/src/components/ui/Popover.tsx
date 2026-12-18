import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cx } from "./cx";

/**
 * Floating layer for dropdown lists, menus and calendars. Rendered into
 * document.body with fixed positioning, so a scrolling dialog body or grid
 * never clips it (no CSS anchor positioning or Popover API: neither exists on
 * Chromium 109 or Safari 15). Flips above the anchor when there is no room
 * below, follows scrolling and resizing, and sits above every modal layer.
 *
 * React events still bubble through the React tree, so key handlers and the
 * dialog's focus logic keep working as if it were inline.
 */
export interface PopoverProps {
  anchorRef: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
  /** Preferred side. Flips when the other side has more room. */
  placement?: "below" | "above";
  /** Match the anchor width (lists). Otherwise size to content (menus, calendar). */
  matchWidth?: boolean;
  align?: "start" | "end";
  className?: string;
  style?: React.CSSProperties;
  popRef?: React.Ref<HTMLDivElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  role?: string;
  id?: string;
  "aria-label"?: string;
}

const GAP = 4;
const MARGIN = 8;
// Above ModalLayer's z-indexes (1000 and counting up per open layer).
const Z = 9000;

export const Popover: React.FC<PopoverProps> = ({
  anchorRef,
  children,
  placement = "below",
  matchWidth = true,
  align = "start",
  className,
  style,
  popRef,
  onKeyDown,
  role,
  id,
  ...aria
}) => {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width?: number; maxHeight: number } | null>(null);

  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const pop = innerRef.current;
    if (!anchor || !pop) return;
    const r = anchor.getBoundingClientRect();
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const below = vh - r.bottom - GAP - MARGIN;
    const above = r.top - GAP - MARGIN;
    const want = pop.scrollHeight;
    const goAbove = placement === "above" ? !(above < want && below > above) : below < want && above > below;
    const maxHeight = Math.max(120, goAbove ? above : below);
    const height = Math.min(want, maxHeight);
    const width = matchWidth ? r.width : undefined;
    const popWidth = width ?? pop.offsetWidth;
    let left = align === "end" ? r.right - popWidth : r.left;
    left = Math.max(MARGIN, Math.min(left, vw - popWidth - MARGIN));
    const top = goAbove ? r.top - GAP - height : r.bottom + GAP;
    setPos((prev) =>
      prev && prev.top === top && prev.left === left && prev.width === width && prev.maxHeight === maxHeight
        ? prev
        : { top, left, width, maxHeight },
    );
  }, [anchorRef, placement, matchWidth, align]);

  useLayoutEffect(() => {
    place();
    const onMove = () => place();
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined" && innerRef.current) {
      ro = new ResizeObserver(onMove);
      ro.observe(innerRef.current);
    }
    return () => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
      ro?.disconnect();
    };
  }, [place]);

  const node = (
    <div
      ref={(el) => {
        innerRef.current = el;
        if (typeof popRef === "function") popRef(el);
        else if (popRef) (popRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
      }}
      id={id}
      role={role}
      aria-label={aria["aria-label"]}
      data-popover="true"
      onKeyDown={onKeyDown}
      className={cx("fixed rounded border border-line bg-surface shadow-dropdown", className)}
      style={{
        zIndex: Z,
        // Off-screen until measured. Not visibility:hidden, which would make
        // content inside (the calendar grid) unable to take focus on open.
        top: pos?.top ?? -9999,
        left: pos?.left ?? -9999,
        width: pos?.width,
        maxHeight: pos?.maxHeight,
        ...style,
      }}
    >
      {children}
    </div>
  );
  return typeof document === "undefined" ? node : createPortal(node, document.body);
};

export default Popover;
