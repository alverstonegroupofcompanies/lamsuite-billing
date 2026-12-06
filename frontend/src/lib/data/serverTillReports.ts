import { apiRequest, type ApiRequestOptions } from "./transport";

/**
 * T3.7 / ONL-001 — the counter's reports are read from the store's book.
 *
 * `GET /api/till-reports/{key}` (T1.8) answers one report for the counter's own
 * store in the tab's own window: paged rows shaped like the till's grid rows,
 * totals across every matching row, and the store's sort/search. The report
 * screens and the engine behind them ask this one door instead of summing this
 * machine's copies of the invoices.
 */

export interface TillReportPage<TRow = Record<string, unknown>> {
  rows: TRow[];
  totalCount: number;
  summary: Record<string, number>;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface TillReportRead {
  from: string;
  to: string;
  q?: string;
  sort?: string;
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
  filters?: Record<string, string | number | boolean | undefined>;
}

export interface TillReportDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
}

export async function readTillReport<TRow = Record<string, unknown>>(
  key: string,
  read: TillReportRead,
  deps: TillReportDeps = {},
): Promise<TillReportPage<TRow>> {
  const response = await apiRequest<Record<string, any>>({
    method: "GET",
    path: `/api/till-reports/${key}`,
    query: {
      from: read.from,
      to: read.to,
      q: read.q,
      sort: read.sort,
      dir: read.dir,
      page: read.page,
      page_size: read.pageSize,
      ...(read.filters ?? {}),
    },
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  const body = response.body ?? {};
  const summary: Record<string, number> = {};
  for (const [name, value] of Object.entries(body.summary ?? {})) {
    summary[name] = Number(value) || 0;
  }

  return {
    rows: Array.isArray(body.rows) ? (body.rows as TRow[]) : [],
    totalCount: Number(body.total_count) || 0,
    summary,
    page: Number(body.page) || 1,
    pageSize: Number(body.page_size) || 50,
    totalPages: Number(body.total_pages) || 1,
  };
}

/** The shape the report framework's screens hand a module and take back. */
export interface ServerReportParams {
  filters: Record<string, any>;
  pagination?: { page: number; pageSize: number };
  sort?: { column: string; direction: "asc" | "desc" };
  searchQuery?: string;
}

export interface ServerReportResult<TRow = any, TSummary = Record<string, number>> {
  rows: TRow[];
  totalCount: number;
  summary: TSummary;
  page: number;
  pageSize: number;
  totalPages: number;
}

/**
 * The date window a report ran for, from the two shapes the modules use: flat
 * `startDate`/`endDate`, or a `date_range` filter. A module with neither states
 * its own window through `fallback` rather than the till silently guessing.
 */
export function reportWindow(
  filters: Record<string, any>,
  fallback?: { from: string; to: string },
): { from: string; to: string } {
  const range = filters.date_range ?? filters.dateRange;
  const from = filters.startDate ?? filters.from ?? range?.startDate;
  const to = filters.endDate ?? filters.to ?? range?.endDate;
  if (from && to) return { from: String(from), to: String(to) };
  if (fallback) return fallback;
  return { from: "", to: "" };
}

/**
 * One report module's runQuery: the window and the module's own filter values go
 * to the store's report door, and its page comes back in the framework's shape.
 */
export async function runServerReport<TRow = any, TSummary = Record<string, number>>(
  key: string,
  params: ServerReportParams,
  extra: Record<string, string | number | boolean | undefined> = {},
  deps: TillReportDeps = {},
): Promise<ServerReportResult<TRow, TSummary>> {
  const window = reportWindow(params.filters);
  const answer = await readTillReport<TRow>(
    key,
    {
      from: window.from,
      to: window.to,
      q: params.searchQuery,
      sort: params.sort?.column,
      dir: params.sort?.direction,
      page: params.pagination?.page,
      pageSize: params.pagination?.pageSize,
      filters: extra,
    },
    deps,
  );

  return {
    rows: answer.rows,
    totalCount: answer.totalCount,
    summary: answer.summary as TSummary,
    page: answer.page,
    pageSize: answer.pageSize,
    totalPages: answer.totalPages,
  };
}
