import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface SlowDeadStockRow {
  product_id: string;
  product_name: string;
  batch_no: string;
  expiry_date: string;
  stock_qty: number;
  purchase_rate: number;
  locked_capital: number;
  last_sale_date: string;
  days_dormant: number;
  dormancy_status: "SLOW MOVING (30D+)" | "NON-MOVING (60D+)" | "DEAD STOCK (90D+)";
}

export const slowDeadStockColumns: ReportColumn<SlowDeadStockRow>[] = [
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
    id: "batch_no",
    header: "Batch No",
    accessor: (r) => r.batch_no,
    align: "center",
    width: 110,
    isDefaultVisible: true,
  },
  {
    id: "expiry_date",
    header: "Expiry Date",
    accessor: (r) => r.expiry_date,
    align: "center",
    width: 100,
    isDefaultVisible: true,
  },
  {
    id: "stock_qty",
    header: "Dormant Qty",
    accessor: (r) => r.stock_qty,
    align: "right",
    width: 110,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "purchase_rate",
    header: "Unit Cost (₹)",
    accessor: (r) => r.purchase_rate,
    align: "right",
    width: 105,
    format: "currency",
    isDefaultVisible: true,
  },
  {
    id: "locked_capital",
    header: "Trapped Capital (₹)",
    accessor: (r) => r.locked_capital,
    align: "right",
    width: 140,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "last_sale_date",
    header: "Last Sale Date",
    accessor: (r) => r.last_sale_date,
    align: "center",
    width: 120,
    isDefaultVisible: true,
  },
  {
    id: "days_dormant",
    header: "Days Idle",
    accessor: (r) => `${r.days_dormant} d`,
    align: "center",
    width: 95,
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "dormancy_status",
    header: "Category",
    accessor: (r) => r.dormancy_status,
    align: "center",
    width: 155,
    format: "badge",
    badgeStyle: (val) => {
      if (val === "DEAD STOCK (90D+)") return "danger";
      if (val === "NON-MOVING (60D+)") return "warning";
      return "info";
    },
    isDefaultVisible: true,
  },
];

export const slowDeadStockFilters: ReportFilterDef[] = [
  {
    id: "dormancyPeriod",
    label: "Inactivity Period",
    type: "select",
    defaultValue: "30",
    options: [
      { label: "30+ Days Inactive (Slow Moving)", value: "30" },
      { label: "60+ Days Inactive (Non-Moving)", value: "60" },
      { label: "90+ Days Inactive (Dead Stock)", value: "90" },
    ],
  },
];

export const slowDeadStockReport: ReportModule<any, SlowDeadStockRow> = {
  id: "slow-dead-stock",
  title: "Slow & Non-Moving Dead Stock Register",
  description: "Identifies trapped capital in stagnant and dormant inventory batches with zero sales over 30, 60, or 90+ days.",
  category: "inventory",
  permission: "reports.inventory.view",
  menuVisibilityKey: "reports",
  keywords: ["dead stock", "slow moving", "non moving", "trapped capital", "stagnant inventory", "dormant batches"],
  defaultSort: { column: "locked_capital", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: slowDeadStockFilters,
  columns: slowDeadStockColumns,
  runQuery: async (params) => {
    const today = storeToday();
    return runServerReport<SlowDeadStockRow>(
      "slow-dead-stock",
      { ...params, filters: { startDate: today, endDate: today, ...params.filters } },
      { dormancy_days: params.filters.dormancyPeriod ?? 30 },
    );
  },
};
