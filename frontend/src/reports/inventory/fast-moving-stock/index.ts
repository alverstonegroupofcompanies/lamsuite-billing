import { storeToday, addDaysToDateString } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface FastMovingStockRow {
  product_id: string;
  product_name: string;
  generic_name?: string;
  total_units_sold: number;
  sales_frequency: number; // number of invoices containing this item
  total_revenue: number;
  current_stock: number;
  daily_velocity: number; // units sold per day
  days_of_stock_cover: number; // runway in days
  velocity_rank: "VERY FAST (A)" | "MODERATE (B)" | "REGULAR (C)";
}

export const fastMovingStockColumns: ReportColumn<FastMovingStockRow>[] = [
  {
    id: "product_name",
    header: "Product / Medicine Name",
    accessor: (r) => r.product_name,
    align: "left",
    width: 220,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "total_units_sold",
    header: "Units Sold",
    accessor: (r) => r.total_units_sold,
    align: "right",
    width: 105,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "sales_frequency",
    header: "Bill Count",
    accessor: (r) => r.sales_frequency,
    align: "right",
    width: 95,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "total_revenue",
    header: "Revenue (₹)",
    accessor: (r) => r.total_revenue,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "daily_velocity",
    header: "Daily Run-rate",
    accessor: (r) => r.daily_velocity,
    align: "right",
    width: 110,
    format: "number",
    isDefaultVisible: true,
  },
  {
    id: "current_stock",
    header: "Current Stock",
    accessor: (r) => r.current_stock,
    align: "right",
    width: 110,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "days_of_stock_cover",
    header: "Stock Cover (Days)",
    accessor: (r) => (r.days_of_stock_cover > 999 ? ">999 d" : `${r.days_of_stock_cover} d`),
    align: "center",
    width: 130,
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "velocity_rank",
    header: "ABC Class",
    accessor: (r) => r.velocity_rank,
    align: "center",
    width: 140,
    format: "badge",
    badgeStyle: (val) => {
      if (val === "VERY FAST (A)") return "success";
      if (val === "MODERATE (B)") return "info";
      return "neutral";
    },
    isDefaultVisible: true,
  },
];

const today = storeToday();
const thirtyDaysAgo = addDaysToDateString(storeToday(), -30);

export const fastMovingStockFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Sales Period",
    type: "date-range",
    defaultValue: { startDate: thirtyDaysAgo, endDate: today },
    required: true,
  },
];

export const fastMovingStockReport: ReportModule<any, FastMovingStockRow> = {
  id: "fast-moving-stock",
  title: "Fast-Moving Velocity & ABC Stock Turnover",
  description: "High-velocity sales analysis calculating item turnover rates, average daily sales velocity, and inventory days of cover.",
  category: "inventory",
  permission: "reports.inventory.view",
  menuVisibilityKey: "reports",
  keywords: ["fast moving", "sales velocity", "turnover", "abc analysis", "runway", "high demand", "top selling"],
  defaultSort: { column: "total_units_sold", direction: "desc" },
  supportedPrintLayouts: ["a4", "thermal", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: fastMovingStockFilters,
  columns: fastMovingStockColumns,
  runQuery: async (params) =>
    runServerReport<FastMovingStockRow>("fast-moving-stock", params),
};
