import React, { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { cx } from "./cx";
import { useVirtualRows } from "./useVirtualRows";
import { EmptyState, ErrorState, LoadingState } from "./States";

/**
 * One table for every list screen.
 * - Sticky header; amounts right-aligned in tabular figures.
 * - Rows virtualised above `virtualizeAfter` rows (fixed row height).
 * - Keyboard: focus the table, ↑/↓ move, Home/End, PageUp/PageDown, Enter
 *   opens the row (onRowActivate). The active row is marked by a bar and a
 *   tint, never by colour alone (aria-selected for screen readers).
 * - Loading, error and empty states built in.
 */

export type Align = "left" | "right" | "center";

export interface Column<Row> {
  key: string;
  header: React.ReactNode;
  /** Plain-text name for sort buttons and screen readers when header is not text. */
  label?: string;
  /** CSS width, e.g. 120 or "18%". Omit for a flexible column. */
  width?: number | string;
  align?: Align;
  /** Amount column: right-aligned, tabular. */
  numeric?: boolean;
  render: (row: Row, index: number) => React.ReactNode;
  /** Footer cell (totals). */
  footer?: React.ReactNode;
  sortable?: boolean;
  /** Truncate with an ellipsis instead of wrapping. Default true. */
  truncate?: boolean;
}

export type SortState = { key: string; direction: "asc" | "desc" } | null;

export interface DataTableProps<Row> {
  columns: ReadonlyArray<Column<Row>>;
  rows: ReadonlyArray<Row>;
  rowKey: (row: Row, index: number) => string | number;
  /** Accessible name of the table. */
  label: string;
  activeIndex?: number;
  onActiveIndexChange?: (index: number) => void;
  onRowActivate?: (row: Row, index: number) => void;
  sort?: SortState;
  onSortChange?: (sort: SortState) => void;
  loading?: boolean;
  error?: { title: string; description?: string; onRetry?: () => void } | null;
  empty?: { title: string; description?: React.ReactNode; action?: React.ReactNode };
  /** Row height in px. Defaults to the density setting: 26 / 30 / 34. */
  rowHeight?: number;
  virtualizeAfter?: number;
  /** Extra classes per row, e.g. for a status tint. */
  rowClassName?: (row: Row, index: number) => string | undefined;
  className?: string;
  /** Focus the table on mount (list screens where the table is the main task). */
  autoFocus?: boolean;
}

export function densityRowHeight(): number {
  if (typeof document === "undefined") return 30;
  const d = document.documentElement.dataset.density;
  return d === "compact" ? 26 : d === "comfortable" ? 34 : 30;
}

const alignCls: Record<Align, string> = { left: "text-left", right: "text-right", center: "text-center" };

export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  label,
  activeIndex: activeProp,
  onActiveIndexChange,
  onRowActivate,
  sort,
  onSortChange,
  loading = false,
  error = null,
  empty = { title: "Nothing to show" },
  rowHeight: rowHeightProp,
  virtualizeAfter = 80,
  rowClassName,
  className,
  autoFocus,
}: DataTableProps<Row>) {
  const rowHeight = rowHeightProp ?? densityRowHeight();
  const [activeLocal, setActiveLocal] = useState(-1);
  const active = activeProp ?? activeLocal;
  const setActive = useCallback(
    (i: number) => {
      if (activeProp === undefined) setActiveLocal(i);
      onActiveIndexChange?.(i);
    },
    [activeProp, onActiveIndexChange],
  );
  const headerHeight = 32;
  const hasFooter = columns.some((c) => c.footer !== undefined);
  const virtual = useVirtualRows(rows.length, rowHeight, {
    enabled: rows.length > virtualizeAfter,
    headerOffset: headerHeight,
    footerOffset: hasFooter ? headerHeight : 0,
  });

  useEffect(() => {
    if (active >= 0) virtual.scrollToIndex(active);
  }, [active]);

  useEffect(() => {
    if (autoFocus) virtual.containerRef.current?.focus();
  }, [autoFocus]);

  const pageSize = Math.max(
    1,
    Math.floor(((virtual.containerRef.current?.clientHeight ?? 400) - headerHeight * (hasFooter ? 2 : 1)) / rowHeight) - 1,
  );

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || rows.length === 0) return;
    const last = rows.length - 1;
    const go = (i: number) => {
      e.preventDefault();
      setActive(Math.max(0, Math.min(last, i)));
    };
    switch (e.key) {
      case "ArrowDown":
        return go(active < 0 ? 0 : active + 1);
      case "ArrowUp":
        return go(active < 0 ? 0 : active - 1);
      case "Home":
        return go(0);
      case "End":
        return go(last);
      case "PageDown":
        return go((active < 0 ? 0 : active) + pageSize);
      case "PageUp":
        return go((active < 0 ? 0 : active) - pageSize);
      case "Enter":
        if (active >= 0 && onRowActivate) {
          e.preventDefault();
          onRowActivate(rows[active], active);
        }
        return;
    }
  };

  const toggleSort = (key: string) => {
    if (!onSortChange) return;
    if (!sort || sort.key !== key) onSortChange({ key, direction: "asc" });
    else if (sort.direction === "asc") onSortChange({ key, direction: "desc" });
    else onSortChange(null);
  };

  const showBody = !loading && !error && rows.length > 0;

  return (
    <div
      ref={virtual.containerRef}
      onScroll={virtual.onScroll}
      tabIndex={0}
      role="region"
      aria-label={label}
      aria-activedescendant={active >= 0 && showBody ? `${label}-row-${active}`.replace(/\s+/g, "-") : undefined}
      onKeyDown={onKeyDown}
      className={cx("ui-focus relative min-h-0 overflow-auto rounded border border-line bg-surface", className)}
    >
      <table
        aria-label={label}
        aria-rowcount={rows.length + 1}
        className="app-sheet w-full table-fixed border-separate border-spacing-0 text-sm text-ink"
      >
        <colgroup>
          {columns.map((c) => (
            <col key={c.key} style={c.width !== undefined ? { width: c.width } : undefined} />
          ))}
        </colgroup>
        <thead>
          <tr style={{ height: headerHeight }}>
            {columns.map((c) => {
              const align = c.align ?? (c.numeric ? "right" : "left");
              const sorted = sort?.key === c.key ? sort.direction : null;
              return (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={sorted ? (sorted === "asc" ? "ascending" : "descending") : undefined}
                  className={cx(
                    "sticky top-0 z-10 whitespace-nowrap border-b border-line bg-surface-subtle px-2.5 text-xs font-medium text-ink-2",
                    alignCls[align],
                  )}
                >
                  {c.sortable && onSortChange ? (
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => toggleSort(c.key)}
                      className={cx("inline-flex items-center gap-1 hover:text-ink", align === "right" && "flex-row-reverse")}
                    >
                      <span>{c.header}</span>
                      {sorted === "asc" ? (
                        <ArrowUp aria-hidden="true" className="h-3 w-3" />
                      ) : sorted === "desc" ? (
                        <ArrowDown aria-hidden="true" className="h-3 w-3" />
                      ) : (
                        <ArrowUpDown aria-hidden="true" className="h-3 w-3 text-ink-3" />
                      )}
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        {showBody && (
          <tbody>
            {virtual.padTop > 0 && (
              <tr aria-hidden="true" style={{ height: virtual.padTop }}>
                <td colSpan={columns.length} />
              </tr>
            )}
            {rows.slice(virtual.start, virtual.end).map((row, k) => {
              const i = virtual.start + k;
              const isActive = i === active;
              return (
                <tr
                  key={rowKey(row, i)}
                  id={`${label}-row-${i}`.replace(/\s+/g, "-")}
                  aria-rowindex={i + 2}
                  aria-selected={isActive}
                  style={{ height: rowHeight }}
                  onClick={() => setActive(i)}
                  onDoubleClick={() => onRowActivate?.(row, i)}
                  className={cx(
                    "cursor-default",
                    isActive ? "bg-accent-soft" : "hover:bg-surface-subtle",
                    rowClassName?.(row, i),
                  )}
                >
                  {columns.map((c, ci) => {
                    const align = c.align ?? (c.numeric ? "right" : "left");
                    return (
                      <td
                        key={c.key}
                        className={cx(
                          "border-b border-line-soft px-2.5 align-middle",
                          alignCls[align],
                          c.numeric && "tabular",
                          c.truncate !== false && "truncate",
                          ci === 0 && "relative",
                        )}
                      >
                        {ci === 0 && isActive && (
                          <span aria-hidden="true" className="absolute inset-y-0 left-0 w-[3px] bg-accent" />
                        )}
                        {c.render(row, i)}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {virtual.padBottom > 0 && (
              <tr aria-hidden="true" style={{ height: virtual.padBottom }}>
                <td colSpan={columns.length} />
              </tr>
            )}
          </tbody>
        )}
        {showBody && hasFooter && (
          <tfoot>
            <tr style={{ height: headerHeight }}>
              {columns.map((c) => {
                const align = c.align ?? (c.numeric ? "right" : "left");
                return (
                  <td
                    key={c.key}
                    className={cx(
                      "sticky bottom-0 border-t border-line bg-surface-subtle px-2.5 font-medium",
                      alignCls[align],
                      c.numeric && "tabular",
                    )}
                  >
                    {c.footer}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        )}
      </table>
      {loading && <LoadingState />}
      {!loading && error && <ErrorState title={error.title} description={error.description} onRetry={error.onRetry} />}
      {!loading && !error && rows.length === 0 && (
        <EmptyState title={empty.title} description={empty.description} action={empty.action} />
      )}
    </div>
  );
}

export default DataTable;
