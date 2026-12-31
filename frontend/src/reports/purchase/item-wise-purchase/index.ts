import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface ItemWisePurchaseRow {
  product_id: string;
  product_name: string;
  hsn_code: string;
  pack_qty: number;
  free_qty: number;
  total_units: number;
  avg_purchase_rate: number;
  discount_amount: number;
  taxable_amount: number;
  total_tax: number;
  total_cost: number;
  charge_allocation: number;
  landed_cost: number;
  supplier_count: number;
}

export const itemWisePurchaseColumns: ReportColumn<ItemWisePurchaseRow>[] = [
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
    accessor: (r) => r.hsn_code || "-",
    align: "center",
    width: 110,
    isDefaultVisible: true,
  },
  {
    id: "pack_qty",
    header: "Billed Packs",
    accessor: (r) => r.pack_qty,
    align: "right",
    width: 105,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "free_qty",
    header: "Free Packs",
    accessor: (r) => r.free_qty,
    align: "right",
    width: 95,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "total_units",
    header: "Total Units",
    accessor: (r) => r.total_units,
    align: "right",
    width: 100,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "avg_purchase_rate",
    header: "Avg Rate (₹)",
    accessor: (r) => r.avg_purchase_rate,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
  },
  {
    id: "discount_amount",
    header: "Discount (₹)",
    accessor: (r) => r.discount_amount,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: false,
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
    header: "Input Tax (₹)",
    accessor: (r) => r.total_tax,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "total_cost",
    header: "Billed Cost (₹)",
    // REP-007: what the supplier billed for the goods, never merged with what was spread onto them.
    accessor: (r) => r.total_cost,
    align: "right",
    width: 135,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "charge_allocation",
    header: "Charge Allocation (₹)",
    accessor: (r) => r.charge_allocation,
    align: "right",
    width: 145,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "landed_cost",
    header: "Landed Cost (₹)",
    accessor: (r) => r.landed_cost,
    align: "right",
    width: 135,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
    canSort: true,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const itemWisePurchaseFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Purchase Period",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
];

export const itemWisePurchaseReport: ReportModule<any, ItemWisePurchaseRow> = {
  id: "item-wise-purchase",
  title: "Item-Wise Inward Procurement Register",
  description: "Product-wise inward register that keeps the three costs apart: what the supplier billed, what bill charges were spread onto the line, and the landed cost that results.",
  category: "purchase",
  permission: "reports.purchase.view",
  menuVisibilityKey: "reports",
  keywords: ["item purchase", "procurement", "product purchase", "free quantity", "purchase rate", "cost analysis", "charges", "landed cost", "allocation"],
  defaultSort: { column: "landed_cost", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: itemWisePurchaseFilters,
  columns: itemWisePurchaseColumns,
  runQuery: async (params) =>
    runServerReport<ItemWisePurchaseRow>("item-wise-purchase", params),
};
