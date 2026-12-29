import { useEffect, useState } from "react";

export const RENDER_STEP = 100;

/**
 * How many rows of a long list to draw. The list itself is whole (search and
 * pickers see every item); only the DOM grows as the operator scrolls.
 *
 * `resetKey` starts again from the top; `highlight` is a keyboard cursor that
 * must always be drawn.
 */
export function useRenderWindow(total: number, resetKey: unknown, highlight = 0) {
  const [limit, setLimit] = useState(RENDER_STEP);

  useEffect(() => setLimit(RENDER_STEP), [resetKey]);

  const count = Math.min(total, Math.max(limit, highlight + 1));
  const hasMore = count < total;
  const showMore = () => setLimit(count + RENDER_STEP);
  const onScroll = (e: React.UIEvent<HTMLElement>) => {
    const el = e.currentTarget;
    if (hasMore && el.scrollHeight - el.scrollTop - el.clientHeight < 400) showMore();
  };

  return { count, hasMore, showMore, onScroll };
}
