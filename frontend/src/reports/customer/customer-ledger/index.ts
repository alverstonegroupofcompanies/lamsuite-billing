import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface CustomerLedgerRow {
  entry_date: string;
  customer_name: string;
  phone?: string;
  voucher_type: "INVOICE" | "PAYMENT" | "CREDIT NOTE";
  voucher_no: string;
  debit_amount: number; // invoices issued (increases balance due)
  credit_amount: number; // payment received or credit note (reduces balance)
  running_balance: number; // net receivable
  payment_mode?: string;
  notes?: string;
}

export const customerLedgerColumns: ReportColumn<CustomerLedgerRow>[] = [
  {
    id: "entry_date",
    header: "Date",
    accessor: (r) => r.entry_date,
    align: "center",
    width: 100,
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "customer_name",
    header: "Customer Name",
    accessor: (r) => r.customer_name,
    align: "left",
    width: 200,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "phone",
    header: "Mobile",
    accessor: (r) => r.phone || "-",
    align: "center",
    width: 120,
    isDefaultVisible: true,
  },
  {
    id: "voucher_type",
    header: "Type",
    accessor: (r) => r.voucher_type,
    align: "center",
    width: 120,
    format: "badge",
    badgeStyle: (val) => {
      if (val === "INVOICE") return "warning";
      if (val === "PAYMENT") return "success";
      return "info";
    },
    isDefaultVisible: true,
  },
  {
    id: "voucher_no",
    header: "Bill / Receipt No",
    accessor: (r) => r.voucher_no,
    align: "left",
    width: 135,
    isDefaultVisible: true,
  },
  {
    id: "debit_amount",
    header: "Debit / Bill (₹)",
    accessor: (r) => (r.debit_amount > 0 ? r.debit_amount : "-"),
    align: "right",
    width: 125,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "credit_amount",
    header: "Credit / Paid (₹)",
    accessor: (r) => (r.credit_amount > 0 ? r.credit_amount : "-"),
    align: "right",
    width: 125,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "running_balance",
    header: "Balance Due (₹)",
    accessor: (r) => r.running_balance,
    align: "right",
    width: 135,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const customerLedgerFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Statement Period",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
  {
    id: "customerName",
    label: "Customer Search",
    type: "text",
    defaultValue: "",
    placeholder: "Filter by customer name or phone...",
  },
];

export const customerLedgerReport: ReportModule<any, CustomerLedgerRow> = {
  id: "customer-ledger",
  title: "Customer Ledger & Udhari Khata Statement",
  description: "Detailed chronological customer account statement tracking bills raised, credit payments received, return notes, and running balance due.",
  category: "customer",
  permission: "reports.customer.view",
  menuVisibilityKey: "reports",
  keywords: ["customer ledger", "udhari khata", "receivables", "credit customer", "statement of account", "customer balance"],
  defaultSort: { column: "entry_date", direction: "asc" },
  supportedPrintLayouts: ["a4", "thermal", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: customerLedgerFilters,
  columns: customerLedgerColumns,
  runQuery: async (params) =>
    runServerReport<CustomerLedgerRow>("customer-ledger", params, {
      customer_id: params.filters.customerId || undefined,
      customer_name: params.filters.customerName || undefined,
    }),
};
