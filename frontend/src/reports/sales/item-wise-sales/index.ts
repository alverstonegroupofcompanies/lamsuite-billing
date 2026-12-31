import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportColumn, ReportFilterDef, ReportModule } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface ItemWiseSalesRow {
  product_id: string;
  product_name: string;
  generic_name?: string;
  hsn_code: string;
  qty_sold: number;
  loose_qty_sold: number;
  free_qty_sold: number;
  free_loose_qty_sold: number;
  discount_given: number;
  taxable_amount: number;
  total_tax: number;
  total_revenue: number;
  avg_rate: number;
}

export const itemWiseSalesColumns: ReportColumn<ItemWiseSalesRow>[] = [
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
    id: "hsn_code",
    header: "HSN / SAC",
    accessor: (r) => r.hsn_code,
    align: "center",
    width: 110,
    isDefaultVisible: true,
  },
  {
    id: "qty_sold",
    header: "Pack Qty",
    accessor: (r) => r.qty_sold,
    align: "right",
    width: 95,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "loose_qty_sold",
    header: "Loose Units",
    accessor: (r) => r.loose_qty_sold,
    align: "right",
    width: 95,
    format: "number",
    isDefaultVisible: false,
    totalType: "sum",
  },
  {
    id: "free_qty_sold",
    header: "Free Packs",
    accessor: (r) => r.free_qty_sold,
    align: "right",
    width: 95,
    format: "number",
    isDefaultVisible: false,
    totalType: "sum",
  },
  {
    id: "free_loose_qty_sold",
    header: "Free Loose Units",
    accessor: (r) => r.free_loose_qty_sold,
    align: "right",
    width: 110,
    format: "number",
    isDefaultVisible: false,
    totalType: "sum",
  },
  {
    id: "avg_rate",
    header: "Avg Rate (₹)",
    accessor: (r) => r.avg_rate,
    align: "right",
    width: 105,
    format: "currency",
    isDefaultVisible: true,
  },
  {
    id: "discount_given",
    header: "Discount (₹)",
    accessor: (r) => r.discount_given,
    align: "right",
    width: 105,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "taxable_amount",
    header: "Taxable Value (₹)",
    accessor: (r) => r.taxable_amount,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "total_tax",
    header: "GST (₹)",
    accessor: (r) => r.total_tax,
    align: "right",
    width: 105,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "total_revenue",
    header: "Gross Revenue (₹)",
    accessor: (r) => r.total_revenue,
    align: "right",
    width: 140,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
    canSort: true,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const itemWiseSalesFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Date Range",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
];

export const itemWiseSalesReport: ReportModule<any, ItemWiseSalesRow> = {
  id: "item-wise-sales",
  title: "Item-Wise Sales Analysis",
  description: "Comprehensive product-level sales breakdown tracking quantities, discounts, tax collections, and total turnover.",
  category: "sales",
  permission: "reports.sales.view",
  menuVisibilityKey: "reports",
  keywords: ["item", "product", "sku", "sales by item", "volume", "turnover"],
  defaultSort: { column: "total_revenue", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: itemWiseSalesFilters,
  columns: itemWiseSalesColumns,
  runQuery: async (params) =>
    runServerReport<ItemWiseSalesRow>("item-wise-sales", params),
};
