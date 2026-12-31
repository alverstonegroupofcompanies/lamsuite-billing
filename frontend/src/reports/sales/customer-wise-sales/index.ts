import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface CustomerWiseSalesRow {
  customer_id: string;
  customer_name: string;
  phone: string;
  gstin: string;
  invoice_count: number;
  total_spend: number;
  total_discount: number;
  avg_basket_value: number;
  last_visit_date: string;
}

export const customerWiseSalesColumns: ReportColumn<CustomerWiseSalesRow>[] = [
  {
    id: "customer_name",
    header: "Customer Name",
    accessor: (r) => r.customer_name,
    align: "left",
    width: 220,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "phone",
    header: "Mobile Number",
    accessor: (r) => r.phone,
    align: "center",
    width: 130,
    isDefaultVisible: true,
  },
  {
    id: "gstin",
    header: "Customer GSTIN",
    accessor: (r) => r.gstin,
    align: "center",
    width: 140,
    isDefaultVisible: false,
  },
  {
    id: "invoice_count",
    header: "Total Bills",
    accessor: (r) => r.invoice_count,
    align: "center",
    width: 100,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "total_spend",
    header: "Total Spend (₹)",
    accessor: (r) => r.total_spend,
    align: "right",
    width: 140,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "total_discount",
    header: "Discount Saved (₹)",
    accessor: (r) => r.total_discount,
    align: "right",
    width: 120,
    format: "currency",
    isDefaultVisible: false,
    totalType: "sum",
  },
  {
    id: "avg_basket_value",
    header: "Avg Basket (₹)",
    accessor: (r) => r.avg_basket_value,
    align: "right",
    width: 120,
    format: "currency",
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "last_visit_date",
    header: "Last Purchase",
    accessor: (r) => r.last_visit_date,
    align: "center",
    width: 110,
    isDefaultVisible: true,
    canSort: true,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const customerWiseSalesFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Date Range",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
];

export const customerWiseSalesReport: ReportModule<any, CustomerWiseSalesRow> = {
  id: "customer-wise-sales",
  title: "Customer-Wise Sales Summary",
  description: "Customer purchasing volume, frequency, average ticket size, and client lifetime revenue rankings.",
  category: "sales",
  permission: "reports.sales.view",
  menuVisibilityKey: "reports",
  keywords: ["customer sales", "top customers", "loyalty", "basket size", "patronage"],
  defaultSort: { column: "total_spend", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: customerWiseSalesFilters,
  columns: customerWiseSalesColumns,
  runQuery: async (params) =>
    runServerReport<CustomerWiseSalesRow>("customer-wise-sales", params),
};
