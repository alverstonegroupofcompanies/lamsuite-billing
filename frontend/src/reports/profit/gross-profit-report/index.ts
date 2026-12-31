import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface GrossProfitRow {
  product_id: string;
  product_name: string;
  qty_sold: number;
  taxable_revenue: number;
  cost_of_goods_sold: number;
  gross_profit: number;
  profit_margin_percent: number;
  profit_status: "HIGH MARGIN (>30%)" | "NORMAL MARGIN" | "LOW MARGIN (<10%)" | "LOSS MAKING";
}

export const grossProfitColumns: ReportColumn<GrossProfitRow>[] = [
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
    id: "qty_sold",
    header: "Qty Sold",
    accessor: (r) => r.qty_sold,
    align: "right",
    width: 95,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "taxable_revenue",
    header: "Sales Value (₹)",
    accessor: (r) => r.taxable_revenue,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "cost_of_goods_sold",
    header: "COGS / Cost (₹)",
    accessor: (r) => r.cost_of_goods_sold,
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
    id: "profit_margin_percent",
    header: "Margin (%)",
    accessor: (r) => `${r.profit_margin_percent.toFixed(1)}%`,
    align: "right",
    width: 105,
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "profit_status",
    header: "Profit Category",
    accessor: (r) => r.profit_status,
    align: "center",
    width: 155,
    format: "badge",
    badgeStyle: (val) => {
      if (val === "LOSS MAKING") return "danger";
      if (val === "LOW MARGIN (<10%)") return "warning";
      if (val === "HIGH MARGIN (>30%)") return "success";
      return "info";
    },
    isDefaultVisible: true,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const grossProfitFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Sales Period",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
];

export const grossProfitReport: ReportModule<any, GrossProfitRow> = {
  id: "gross-profit-report",
  title: "Gross Profit & Product Margin Analysis",
  description: "Product-level profitability analysis comparing selling price vs landed cost to evaluate gross profits and margin percentages.",
  category: "profit",
  permission: "reports.financial.view",
  menuVisibilityKey: "reports",
  keywords: ["profit", "margin", "gross profit", "cogs", "cost of goods", "profitability", "loss making"],
  defaultSort: { column: "gross_profit", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: grossProfitFilters,
  columns: grossProfitColumns,
  runQuery: async (params) =>
    runServerReport<GrossProfitRow>("gross-profit-report", params),
};
