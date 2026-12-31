import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface DailyProfitSummaryRow {
  date: string;
  bill_count: number;
  gross_sales: number;
  returns_amount: number;
  net_sales: number;
  cogs_amount: number;
  gross_profit: number;
  margin_percent: number;
}

export const dailyProfitColumns: ReportColumn<DailyProfitSummaryRow>[] = [
  {
    id: "date",
    header: "Date",
    accessor: (r) => r.date,
    align: "center",
    width: 110,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "bill_count",
    header: "Bills",
    accessor: (r) => r.bill_count,
    align: "center",
    width: 80,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "gross_sales",
    header: "Gross Sales (₹)",
    accessor: (r) => r.gross_sales,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "returns_amount",
    header: "Returns (₹)",
    accessor: (r) => r.returns_amount,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "net_sales",
    header: "Net Sales (₹)",
    accessor: (r) => r.net_sales,
    align: "right",
    width: 135,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "cogs_amount",
    header: "COGS / Cost (₹)",
    accessor: (r) => r.cogs_amount,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "gross_profit",
    header: "Gross Profit (₹)",
    accessor: (r) => r.gross_profit,
    align: "right",
    width: 135,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "margin_percent",
    header: "Net Margin (%)",
    accessor: (r) => `${r.margin_percent.toFixed(1)}%`,
    align: "right",
    width: 110,
    isDefaultVisible: true,
    canSort: true,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const dailyProfitFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Statement Period",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
];

export const dailyProfitSummaryReport: ReportModule<any, DailyProfitSummaryRow> = {
  id: "daily-profit-summary",
  title: "Daily Profitability & Margin Summary",
  description: "Day-by-day executive profitability audit tracking gross sales, customer returns, net revenue, cost of goods sold, and gross margins.",
  category: "profit",
  permission: "reports.financial.view",
  menuVisibilityKey: "reports",
  keywords: ["daily profit", "margin", "day wise profit", "cogs", "executive summary", "gross margin"],
  defaultSort: { column: "date", direction: "desc" },
  supportedPrintLayouts: ["a4", "thermal", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: dailyProfitFilters,
  columns: dailyProfitColumns,
  runQuery: async (params) =>
    runServerReport<DailyProfitSummaryRow>("daily-profit-summary", params),
};
