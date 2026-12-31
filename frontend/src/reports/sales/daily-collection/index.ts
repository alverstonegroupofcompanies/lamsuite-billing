import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface DailyCollectionRow {
  category: string;
  count: number;
  amount: number;
  sharePercent: number;
  note?: string;
}

export const dailyCollectionColumns: ReportColumn<DailyCollectionRow>[] = [
  {
    id: "category",
    header: "Collection / Tender Mode",
    accessor: (r) => r.category,
    align: "left",
    width: 260,
    isDefaultVisible: true,
    canHide: false,
    canSort: false,
  },
  {
    id: "count",
    header: "Transactions",
    accessor: (r) => r.count,
    align: "center",
    width: 120,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "amount",
    header: "Amount (₹)",
    accessor: (r) => r.amount,
    align: "right",
    width: 160,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
  },
  {
    id: "sharePercent",
    header: "Share (%)",
    accessor: (r) => r.sharePercent,
    align: "right",
    width: 120,
    format: "percentage",
    isDefaultVisible: true,
  },
  {
    id: "note",
    header: "Remarks / Accounting Impact",
    accessor: (r) => r.note || "-",
    align: "left",
    width: 220,
    isDefaultVisible: true,
  },
];

const today = storeToday();

export const dailyCollectionFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Date Range",
    type: "date-range",
    defaultValue: { startDate: today, endDate: today },
    required: true,
  },
];

export const dailyCollectionReport: ReportModule<any, DailyCollectionRow> = {
  id: "daily-collection",
  title: "Daily Collection Summary",
  description: "End-of-day counter reconciliation, cash drawer balance, digital payments, and gross vs net sales.",
  category: "sales",
  permission: "reports.sales.view",
  menuVisibilityKey: "reports",
  keywords: ["daily", "collection", "tender", "cash", "upi", "drawer", "shift", "reconciliation"],
  supportedPrintLayouts: ["thermal", "a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: dailyCollectionFilters,
  columns: dailyCollectionColumns,
  runQuery: async (params) =>
    runServerReport<DailyCollectionRow>("daily-collection", params),
};
