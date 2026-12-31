import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportColumn, ReportFilterDef, ReportModule } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface DiscountAnalysisRow {
  invoice_number: string;
  invoice_date: string;
  customer_name: string;
  gross_subtotal: number;
  discount_amount: number;
  discount_percent: number;
  grand_total: number;
  payment_mode: string;
}

export const discountColumns: ReportColumn<DiscountAnalysisRow>[] = [
  {
    id: "invoice_number",
    header: "Bill No",
    accessor: (r) => r.invoice_number,
    align: "left",
    width: 130,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "invoice_date",
    header: "Date",
    accessor: (r) => r.invoice_date,
    align: "center",
    width: 100,
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "customer_name",
    header: "Customer",
    accessor: (r) => r.customer_name,
    align: "left",
    width: 190,
    isDefaultVisible: true,
  },
  {
    id: "gross_subtotal",
    header: "Gross Value (₹)",
    accessor: (r) => r.gross_subtotal,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "discount_amount",
    header: "Discount (₹)",
    accessor: (r) => r.discount_amount,
    align: "right",
    width: 120,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "discount_percent",
    header: "Effective Disc %",
    accessor: (r) => r.discount_percent,
    align: "right",
    width: 120,
    format: "percentage",
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "grand_total",
    header: "Billed Total (₹)",
    accessor: (r) => r.grand_total,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "payment_mode",
    header: "Payment",
    accessor: (r) => r.payment_mode,
    align: "center",
    width: 100,
    isDefaultVisible: true,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const discountFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Date Range",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
];

export const discountReport: ReportModule<any, DiscountAnalysisRow> = {
  id: "discount-report",
  title: "Discounts & Scheme Concessions",
  description: "Audit trail of price markdowns, trade discounts, and promotional schemes given to customers.",
  category: "sales",
  permission: "reports.sales.view",
  menuVisibilityKey: "reports",
  keywords: ["discount", "concession", "markdown", "scheme", "margin loss"],
  defaultSort: { column: "discount_amount", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: discountFilters,
  columns: discountColumns,
  runQuery: async (params) =>
    runServerReport<DiscountAnalysisRow>("discount-report", params),
};
