import React from "react";
import { ArrowUpDown, ArrowUp, ArrowDown, ChevronLeft, ChevronRight, Inbox } from "lucide-react";
import type { ReportColumn, ReportSortState } from "../types";

interface ReportTableGridProps<TRow = any> {
  columns: ReportColumn<TRow>[];
  rows: TRow[];
  visibleColumnIds: string[];
  sort?: ReportSortState;
  onSortChange?: (columnId: string) => void;
  summary?: Record<string, any>;
  isLoading?: boolean;
  emptyMessage?: string;

  // Pagination
  page?: number;
  pageSize?: number;
  totalCount?: number;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
}

export const ReportTableGrid: React.FC<ReportTableGridProps> = ({
  columns,
  rows,
  visibleColumnIds,
  sort,
  onSortChange,
  summary,
  isLoading = false,
  emptyMessage = "No records found matching the active criteria.",
  page = 1,
  pageSize = 25,
  totalCount = 0,
  onPageChange,
  onPageSizeChange,
}) => {
  const activeColumns = columns.filter((c) => visibleColumnIds.includes(c.id));

  const formatCellValue = (col: ReportColumn, val: any, row: any) => {
    if (col.renderCell) {
      return col.renderCell(row, val);
    }

    if (val === null || val === undefined || val === "") {
      return <span className="text-ink-3">-</span>;
    }

    if (col.format === "currency") {
      const n = Number(val) || 0;
      return (
        <span className="font-mono tabular-nums text-ink font-medium">
          ₹{n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </span>
      );
    }

    if (col.format === "percentage") {
      const n = Number(val) || 0;
      return <span className="font-mono tabular-nums text-ink">{n.toFixed(1)}%</span>;
    }

    if (col.format === "number") {
      const n = Number(val) || 0;
      return <span className="font-mono tabular-nums text-ink">{n.toLocaleString("en-IN")}</span>;
    }

    if (col.format === "badge") {
      const style = col.badgeStyle ? col.badgeStyle(val, row) : "neutral";
      const styleClasses = {
        success: "bg-ok-bg text-ok border-ok-line",
        warning: "bg-warn-bg text-warn border-warn-line",
        danger: "bg-danger-bg text-danger border-danger-line",
        info: "bg-accent-soft text-accent border-accent",
        neutral: "bg-canvas text-ink border-line",
      }[style];

      return (
        <span className={`inline-block px-2 py-0.5 rounded text-xs font-semibold border ${styleClasses}`}>
          {String(val)}
        </span>
      );
    }

    return String(val);
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  return (
    <div className="flex flex-col flex-1 overflow-hidden bg-surface">
      {/* Table Area */}
      <div className="flex-1 overflow-auto border-b border-line">
        <table className="app-sheet w-full text-left border-collapse min-w-[700px]">
          <thead className="bg-surface-subtle sticky top-0 z-10 border-b border-line">
            <tr>
              {activeColumns.map((col) => {
                const isSorted = sort?.column === col.id;
                const isAsc = isSorted && sort?.direction === "asc";

                return (
                  <th
                    key={col.id}
                    onClick={() => col.canSort && onSortChange && onSortChange(col.id)}
                    style={{ width: col.width }}
                    className={`px-3 py-2.5 text-xs font-semibold text-ink-2  select-none ${
                      col.align === "right"
                        ? "text-right"
                        : col.align === "center"
                        ? "text-center"
                        : "text-left"
                    } ${col.canSort ? "cursor-pointer hover:bg-canvas transition-colors" : ""}`}
                  >
                    <div
                      className={`flex items-center gap-1.5 ${
                        col.align === "right"
                          ? "justify-end"
                          : col.align === "center"
                          ? "justify-center"
                          : "justify-start"
                      }`}
                    >
                      <span>{col.header}</span>
                      {col.canSort && (
                        <span className="text-ink-3">
                          {isSorted ? (
                            isAsc ? (
                              <ArrowUp className="w-3.5 h-3.5 text-accent" />
                            ) : (
                              <ArrowDown className="w-3.5 h-3.5 text-accent" />
                            )
                          ) : (
                            <ArrowUpDown className="w-3 h-3 text-ink-3" />
                          )}
                        </span>
                      )}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody className="divide-y divide-line-soft text-xs">
            {isLoading ? (
              <tr>
                <td colSpan={activeColumns.length} className="py-12 text-center text-ink-3">
                  <div className="inline-block animate-spin rounded-full h-8 w-8 border-2 border-accent border-t-transparent" />
                  <p className="mt-2 text-xs font-medium text-ink-2">Executing database report query...</p>
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={activeColumns.length} className="py-16 text-center text-ink-3">
                  <Inbox className="w-10 h-10 mx-auto text-ink-3 mb-2" />
                  <p className="text-sm font-medium text-ink-2">{emptyMessage}</p>
                  <p className="text-xs text-ink-3 mt-1">Try adjusting your date range or filters above.</p>
                </td>
              </tr>
            ) : (
              rows.map((row, idx) => (
                <tr
                  key={idx}
                  className="hover:bg-accent-soft transition-colors duration-75 group"
                >
                  {activeColumns.map((col) => {
                    const val = col.accessor(row);
                    return (
                      <td
                        key={col.id}
                        className={`px-3 py-2 text-ink ${
                          col.align === "right"
                            ? "text-right"
                            : col.align === "center"
                            ? "text-center"
                            : "text-left"
                        }`}
                      >
                        {formatCellValue(col, val, row)}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>

          {/* Sticky Totals Footer */}
          {summary && rows.length > 0 && (
            <tfoot className="bg-canvas sticky bottom-0 z-10 border-t-2 border-line font-semibold text-xs text-ink shadow-xs">
              <tr>
                {activeColumns.map((col, idx) => {
                  const summaryVal = summary[col.id];
                  if (summaryVal !== undefined) {
                    return (
                      <td
                        key={col.id}
                        className={`px-3 py-2.5 ${
                          col.align === "right"
                            ? "text-right font-mono"
                            : col.align === "center"
                            ? "text-center"
                            : "text-left"
                        }`}
                      >
                        {col.format === "currency"
                          ? `₹${Number(summaryVal).toLocaleString("en-IN", {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}`
                          : summaryVal}
                      </td>
                    );
                  }

                  if (idx === 0) {
                    return (
                      <td key={col.id} className="px-3 py-2.5 text-ink font-semibold ">
                        TOTALS
                      </td>
                    );
                  }

                  return <td key={col.id} className="px-3 py-2.5" />;
                })}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {/* Pagination Bar */}
      {totalCount > 0 && onPageChange && (
        <div className="px-4 py-2 bg-surface-subtle border-t border-line flex items-center justify-between text-xs text-ink-2 select-none">
          <div className="flex items-center gap-3">
            <span>
              Showing <strong className="text-ink">{Math.min((page - 1) * pageSize + 1, totalCount)}</strong> to{" "}
              <strong className="text-ink">{Math.min(page * pageSize, totalCount)}</strong> of{" "}
              <strong className="text-ink">{totalCount.toLocaleString("en-IN")}</strong> records
            </span>
            {onPageSizeChange && (
              <div className="flex items-center gap-1.5 ml-4">
                <span className="text-ink-3">Per page:</span>
                <select
                  value={pageSize}
                  onChange={(e) => onPageSizeChange(Number(e.target.value))}
                  className="bg-surface border border-line rounded px-1.5 py-0.5 text-xs text-ink font-medium"
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={250}>250</option>
                </select>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onPageChange(page - 1)}
              disabled={page <= 1 || isLoading}
              className="p-1 rounded border border-line bg-surface hover:bg-canvas disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronLeft className="w-4 h-4 text-ink-2" />
            </button>
            <span className="text-xs font-medium text-ink">
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              onClick={() => onPageChange(page + 1)}
              disabled={page >= totalPages || isLoading}
              className="p-1 rounded border border-line bg-surface hover:bg-canvas disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronRight className="w-4 h-4 text-ink-2" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
