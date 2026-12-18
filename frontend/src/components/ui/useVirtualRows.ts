import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * Fixed-height row windowing: renders only the rows in view plus an overscan.
 * Rows must all be `rowHeight` px tall. No dependency, works on Chromium 109
 * and Safari 15 (ResizeObserver is in both).
 */
export interface VirtualRows {
  containerRef: React.RefObject<HTMLDivElement | null>;
  start: number;
  end: number; // exclusive
  padTop: number;
  padBottom: number;
  onScroll: () => void;
  /** Scroll so row `index` is visible. */
  scrollToIndex: (index: number) => void;
}

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function useVirtualRows(
  count: number,
  rowHeight: number,
  {
    overscan = 8,
    enabled = true,
    headerOffset = 0,
    footerOffset = 0,
  }: {
    overscan?: number;
    enabled?: boolean;
    /** Height of a sticky header above the rows (it covers the top of the view). */
    headerOffset?: number;
    /** Height of a sticky footer below the rows (it covers the bottom of the view). */
    footerOffset?: number;
  } = {},
): VirtualRows {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);

  useIsoLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => setHeight(el.clientHeight || 600);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const onScroll = useCallback(() => {
    const el = containerRef.current;
    if (el) setScrollTop(el.scrollTop);
  }, []);

  const scrollToIndex = useCallback(
    (index: number) => {
      const el = containerRef.current;
      if (!el) return;
      // Row position in scroll content, below the header.
      const top = headerOffset + index * rowHeight;
      const bottom = top + rowHeight;
      const viewTop = el.scrollTop + headerOffset;
      const viewBottom = el.scrollTop + el.clientHeight - footerOffset;
      if (top < viewTop) el.scrollTop = top - headerOffset;
      else if (bottom > viewBottom) el.scrollTop = bottom - el.clientHeight + footerOffset;
    },
    [rowHeight, headerOffset, footerOffset],
  );

  if (!enabled) {
    return { containerRef, start: 0, end: count, padTop: 0, padBottom: 0, onScroll, scrollToIndex };
  }

  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const visible = Math.ceil(height / rowHeight) + overscan * 2;
  const last = Math.min(count, first + visible);
  return {
    containerRef,
    start: first,
    end: last,
    padTop: first * rowHeight,
    padBottom: Math.max(0, (count - last) * rowHeight),
    onScroll,
    scrollToIndex,
  };
}
