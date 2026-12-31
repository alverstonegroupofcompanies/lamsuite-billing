import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface LowStockReorderRow {
  product_id: string;
  product_name: string;
  generic_name?: string;
  rack_location?: string;
  current_stock: number;
  reorder_level: number;
  deficit_qty: number;
  suggested_order_qty: number;
  purchase_rate: number;
  estimated_order_value: number;
  stock_status: "CRITICAL OUT OF STOCK" | "LOW STOCK REORDER";
}

export const lowStockReorderColumns: ReportColumn<LowStockReorderRow>[] = [
  {
    id: "product_name",
    header: "Medicine / Product Name",
    accessor: (r) => r.product_name,
    align: "left",
    width: 220,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "generic_name",
    header: "Generic Composition",
    accessor: (r) => r.generic_name || "-",
    align: "left",
    width: 170,
    isDefaultVisible: true,
  },
  {
    id: "rack_location",
    header: "Rack / Shelf",
    accessor: (r) => r.rack_location || "-",
    align: "center",
    width: 110,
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
    canSort: true,
  },
  {
    id: "reorder_level",
    header: "Min Level",
    accessor: (r) => r.reorder_level,
    align: "right",
    width: 95,
    format: "number",
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "deficit_qty",
    header: "Deficit Qty",
    accessor: (r) => r.deficit_qty,
    align: "right",
    width: 100,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "suggested_order_qty",
    header: "Suggested PO Qty",
    accessor: (r) => r.suggested_order_qty,
    align: "right",
    width: 130,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "purchase_rate",
    header: "Cost Rate (₹)",
    accessor: (r) => r.purchase_rate,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
  },
  {
    id: "estimated_order_value",
    header: "Est PO Value (₹)",
    accessor: (r) => r.estimated_order_value,
    align: "right",
    width: 135,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "stock_status",
    header: "Status",
    accessor: (r) => r.stock_status,
    align: "center",
    width: 150,
    format: "badge",
    badgeStyle: (val) => (val === "CRITICAL OUT OF STOCK" ? "danger" : "warning"),
    isDefaultVisible: true,
  },
];

export const lowStockReorderFilters: ReportFilterDef[] = [
  {
    id: "urgency",
    label: "Filter Level",
    type: "select",
    defaultValue: "all",
    options: [
      { label: "All Reorder Items (<= Min Level)", value: "all" },
      { label: "Critical Only (0 or Negative Stock)", value: "critical" },
      { label: "Low Stock Warning Only", value: "low" },
    ],
  },
];

export const lowStockReorderReport: ReportModule<any, LowStockReorderRow> = {
  id: "low-stock-reorder",
  title: "Low Stock & Reorder Suggestion Register",
  description: "Automated replenishment report flagging products whose stock is below minimum reorder thresholds with suggested purchase quantities.",
  category: "inventory",
  permission: "reports.inventory.view",
  menuVisibilityKey: "reports",
  keywords: ["low stock", "reorder", "purchase order", "replenishment", "shortage", "out of stock", "min level"],
  defaultSort: { column: "deficit_qty", direction: "desc" },
  supportedPrintLayouts: ["a4", "thermal", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: lowStockReorderFilters,
  columns: lowStockReorderColumns,
  runQuery: async (params) => {
    const today = storeToday();
    return runServerReport<LowStockReorderRow>(
      "low-stock-reorder",
      { ...params, filters: { startDate: today, endDate: today, ...params.filters } },
      { urgency: params.filters.urgency || "all" },
    );
  },
};
