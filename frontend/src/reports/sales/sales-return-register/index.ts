import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportColumn, ReportFilterDef, ReportModule } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface SalesReturnRow {
  return_id: string;
  return_number: string;
  return_date: string;
  original_invoice_number: string;
  customer_name: string;
  customer_phone: string;
  return_reason: string;
  items_count: number;
  subtotal: number;
  tax_total: number;
  refund_amount: number;
  payment_mode: string;
}

export const salesReturnColumns: ReportColumn<SalesReturnRow>[] = [
  {
    id: "return_number",
    header: "Return Voucher No",
    accessor: (r) => r.return_number,
    align: "left",
    width: 140,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "return_date",
    header: "Date",
    accessor: (r) => r.return_date,
    align: "center",
    width: 100,
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "original_invoice_number",
    header: "Original Bill No",
    accessor: (r) => r.original_invoice_number || "-",
    align: "left",
    width: 130,
    isDefaultVisible: true,
  },
  {
    id: "customer_name",
    header: "Customer",
    accessor: (r) => r.customer_name,
    align: "left",
    width: 180,
    isDefaultVisible: true,
  },
  {
    id: "return_reason",
    header: "Reason for Return",
    accessor: (r) => r.return_reason || "Customer Return",
    align: "left",
    width: 180,
    isDefaultVisible: true,
  },
  {
    id: "items_count",
    header: "Items",
    accessor: (r) => r.items_count,
    align: "center",
    width: 80,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "subtotal",
    header: "Taxable Value (₹)",
    accessor: (r) => r.subtotal,
    align: "right",
    width: 120,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "tax_total",
    header: "Tax Reversed (₹)",
    accessor: (r) => r.tax_total,
    align: "right",
    width: 120,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "refund_amount",
    header: "Refund Amount (₹)",
    accessor: (r) => r.refund_amount,
    align: "right",
    width: 135,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "payment_mode",
    header: "Refund Mode",
    accessor: (r) => r.payment_mode,
    align: "center",
    width: 110,
    isDefaultVisible: true,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const salesReturnFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Date Range",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
];

export const salesReturnReport: ReportModule<any, SalesReturnRow> = {
  id: "sales-return-register",
  title: "Sales Returns & Credit Notes Register",
  description: "Detailed register of returned merchandise, reversal of output tax liability, and customer refund vouchers.",
  category: "sales",
  permission: "reports.sales.view",
  menuVisibilityKey: "reports",
  keywords: ["sales return", "credit note", "refund", "reversal", "returned goods", "restock"],
  defaultSort: { column: "return_date", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: salesReturnFilters,
  columns: salesReturnColumns,
  runQuery: async (params) =>
    runServerReport<SalesReturnRow>("sales-return-register", params),
};

export const salesReturnRegisterReport = salesReturnReport;
