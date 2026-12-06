import { apiRequest, type ApiRequestOptions } from "./transport";

/**
 * T3.6 / ONL-001 — the store's dashboard figures for one window.
 *
 * Sales, tenders, GST slabs and the round-off are the store's own rows, computed by the
 * same outward-sales service the reports answer from, so the dashboard and the reports
 * cannot drift apart by a paisa. The till sends the window and nothing else; the counter's
 * token decides whose book is read.
 */

export interface DashboardReadDeps {
  fetchFn?: typeof fetch;
  identity?: ApiRequestOptions["identity"];
  timeoutMs?: number;
}

export interface ServerGstSlab {
  rate: number;
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  totalTax: number;
}

export interface ServerDashboardMetrics {
  dateRange: { startDate: string; endDate: string };
  timezone: string;
  netSales: number;
  grossSales: number;
  totalReturns: number;
  billsCount: number;
  returnsCount: number;
  averageTicket: number;
  payments: {
    cash: number;
    upi: number;
    card: number;
    bankTransfer: number;
    credit: number;
    other: number;
    digitalTotal: number;
    digitalPercent: number;
    totalCollected: number;
  };
  gst: {
    slabs: ServerGstSlab[];
    totalTaxable: number;
    totalCgst: number;
    totalSgst: number;
    totalIgst: number;
    totalRoundOff: number;
    totalTaxAccrued: number;
  };
}

export async function readDashboardMetrics(
  window: { startDate: string; endDate: string },
  deps: DashboardReadDeps = {}
): Promise<ServerDashboardMetrics> {
  const response = await apiRequest<Record<string, any>>({
    method: "GET",
    path: "/api/dashboard/metrics",
    query: { start_date: window.startDate, end_date: window.endDate },
    fetchFn: deps.fetchFn,
    identity: deps.identity,
    timeoutMs: deps.timeoutMs,
  });

  const body = response.body ?? {};
  const payments = body.payments ?? {};
  const gst = body.gst ?? {};
  const slabs = Array.isArray(gst.slabs) ? (gst.slabs as Record<string, any>[]) : [];

  return {
    dateRange: {
      startDate: String(body.date_range?.start_date ?? window.startDate),
      endDate: String(body.date_range?.end_date ?? window.endDate),
    },
    timezone: String(body.timezone ?? ""),
    netSales: Number(body.net_sales ?? 0) || 0,
    grossSales: Number(body.gross_sales ?? 0) || 0,
    totalReturns: Number(body.total_returns ?? 0) || 0,
    billsCount: Number(body.bills_count ?? 0) || 0,
    returnsCount: Number(body.returns_count ?? 0) || 0,
    averageTicket: Number(body.average_ticket ?? 0) || 0,
    payments: {
      cash: Number(payments.cash ?? 0) || 0,
      upi: Number(payments.upi ?? 0) || 0,
      card: Number(payments.card ?? 0) || 0,
      bankTransfer: Number(payments.bank_transfer ?? 0) || 0,
      credit: Number(payments.credit ?? 0) || 0,
      other: Number(payments.other ?? 0) || 0,
      digitalTotal: Number(payments.digital_total ?? 0) || 0,
      digitalPercent: Number(payments.digital_percent ?? 0) || 0,
      totalCollected: Number(payments.total_collected ?? 0) || 0,
    },
    gst: {
      slabs: slabs.map((row) => ({
        rate: Number(row.rate ?? 0) || 0,
        taxableValue: Number(row.taxable_value ?? 0) || 0,
        cgstAmount: Number(row.cgst_amount ?? 0) || 0,
        sgstAmount: Number(row.sgst_amount ?? 0) || 0,
        igstAmount: Number(row.igst_amount ?? 0) || 0,
        totalTax: Number(row.total_tax ?? 0) || 0,
      })),
      totalTaxable: Number(gst.total_taxable ?? 0) || 0,
      totalCgst: Number(gst.total_cgst ?? 0) || 0,
      totalSgst: Number(gst.total_sgst ?? 0) || 0,
      totalIgst: Number(gst.total_igst ?? 0) || 0,
      totalRoundOff: Number(gst.total_round_off ?? 0) || 0,
      totalTaxAccrued: Number(gst.total_tax_accrued ?? 0) || 0,
    },
  };
}
