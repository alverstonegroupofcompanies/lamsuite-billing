import { apiRequest, type ApiRequestOptions } from "./transport";

/**
 * T3.6 / ONL-001 — the store's statutory audit answer.
 *
 * The audit runs over the store's own invoices and lines (a bill rung up at another
 * counter is included, and a store it cannot reach is a failed read). The till names
 * the window and the store's state; the store decides what the book says.
 */

export interface ReportReadDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
}

export interface ServerTaxAnomaly {
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  anomalyType: string;
  severity: "error" | "warning";
  description: string;
  expected?: string | number;
  actual?: string | number;
}

export interface ServerTaxReconciliation {
  generatedAt: string;
  startDate: string;
  endDate: string;
  totalInvoicesAudited: number;
  cleanInvoicesCount: number;
  anomaliesCount: number;
  financialSummary: {
    totalTaxable: number;
    totalCgst: number;
    totalSgst: number;
    totalIgst: number;
    totalCess: number;
    totalTax: number;
    totalRoundOff: number;
    totalGrand: number;
  };
  anomalies: ServerTaxAnomaly[];
}

export interface ServerExpenseRow {
  expenseId: string | null;
  date: string;
  head: string;
  amount: number;
  paymentMode: string;
  referenceNo: string;
  notes: string;
}

/**
 * The store's own expenditure book for a window: manual expenses it booked, as the
 * expense register lists them. A purchase bill's expense-treated charge is not a
 * manual expense and stays out of the till's book.
 */
export async function readExpenseRegister(
  window: { startDate?: string; endDate?: string },
  deps: ReportReadDeps = {}
): Promise<ServerExpenseRow[]> {
  const response = await apiRequest<Record<string, any>>({
    method: "GET",
    path: "/api/reports/expense-register",
    query: { start_date: window.startDate, end_date: window.endDate, source: "manual" },
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  const rows = Array.isArray(response.body?.rows) ? (response.body.rows as Record<string, any>[]) : [];

  return rows.map((row) => ({
    expenseId: row.expense_id === null || row.expense_id === undefined ? null : String(row.expense_id),
    date: String(row.date ?? ""),
    head: String(row.head ?? ""),
    amount: Number(row.amount ?? 0) || 0,
    paymentMode: String(row.payment_mode ?? "Cash"),
    referenceNo: String(row.reference_no ?? ""),
    notes: String(row.note ?? ""),
  }));
}

export async function readTaxReconciliation(
  window: { startDate: string; endDate: string },
  storeStateCode: string,
  deps: ReportReadDeps = {}
): Promise<ServerTaxReconciliation> {
  const response = await apiRequest<Record<string, any>>({
    method: "GET",
    path: "/api/reports/tax-reconciliation",
    query: { start_date: window.startDate, end_date: window.endDate, store_state_code: storeStateCode },
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  const body = response.body ?? {};
  const summary = body.financial_summary ?? {};
  const rows = Array.isArray(body.anomalies) ? (body.anomalies as Record<string, any>[]) : [];

  return {
    generatedAt: String(body.generated_at ?? ""),
    startDate: String(body.period?.start_date ?? window.startDate),
    endDate: String(body.period?.end_date ?? window.endDate),
    totalInvoicesAudited: Number(body.total_invoices_audited ?? 0) || 0,
    cleanInvoicesCount: Number(body.clean_invoices_count ?? 0) || 0,
    anomaliesCount: Number(body.anomalies_count ?? rows.length) || 0,
    financialSummary: {
      totalTaxable: Number(summary.total_taxable ?? 0) || 0,
      totalCgst: Number(summary.total_cgst ?? 0) || 0,
      totalSgst: Number(summary.total_sgst ?? 0) || 0,
      totalIgst: Number(summary.total_igst ?? 0) || 0,
      totalCess: Number(summary.total_cess ?? 0) || 0,
      totalTax: Number(summary.total_tax ?? 0) || 0,
      totalRoundOff: Number(summary.total_round_off ?? 0) || 0,
      totalGrand: Number(summary.total_grand ?? 0) || 0,
    },
    anomalies: rows.map((row) => ({
      invoiceId: String(row.invoice_id ?? ""),
      invoiceNumber: String(row.invoice_number ?? ""),
      invoiceDate: String(row.invoice_date ?? ""),
      anomalyType: String(row.anomaly_type ?? ""),
      severity: row.severity === "warning" ? "warning" : "error",
      description: String(row.description ?? ""),
      expected: row.expected === null || row.expected === undefined ? undefined : row.expected,
      actual: row.actual === null || row.actual === undefined ? undefined : row.actual,
    })),
  };
}
