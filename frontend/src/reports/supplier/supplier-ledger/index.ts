import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface SupplierLedgerRow {
  entry_date: string;
  supplier_name: string;
  voucher_type: "PURCHASE" | "PAYMENT" | "DEBIT NOTE";
  voucher_no: string;
  debit_amount: number; // payments / debit notes
  credit_amount: number; // purchases
  running_balance: number; // net payable
  payment_mode?: string;
  notes?: string;
}

export const supplierLedgerColumns: ReportColumn<SupplierLedgerRow>[] = [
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
    id: "supplier_name",
    header: "Supplier Name",
    accessor: (r) => r.supplier_name,
    align: "left",
    width: 200,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "voucher_type",
    header: "Voucher Type",
    accessor: (r) => r.voucher_type,
    align: "center",
    width: 120,
    format: "badge",
    badgeStyle: (val) => {
      if (val === "PURCHASE") return "warning";
      if (val === "PAYMENT") return "success";
      return "info";
    },
    isDefaultVisible: true,
  },
  {
    id: "voucher_no",
    header: "Voucher / Ref No",
    accessor: (r) => r.voucher_no,
    align: "left",
    width: 130,
    isDefaultVisible: true,
  },
  {
    id: "debit_amount",
    header: "Debit / Paid (₹)",
    accessor: (r) => (r.debit_amount > 0 ? r.debit_amount : "-"),
    align: "right",
    width: 125,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "credit_amount",
    header: "Credit / Inward (₹)",
    accessor: (r) => (r.credit_amount > 0 ? r.credit_amount : "-"),
    align: "right",
    width: 125,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "running_balance",
    header: "Balance Payable (₹)",
    accessor: (r) => r.running_balance,
    align: "right",
    width: 140,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
  },
  {
    id: "notes",
    header: "Remarks",
    accessor: (r) => r.notes || "-",
    align: "left",
    width: 150,
    isDefaultVisible: false,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const supplierLedgerFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Statement Period",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
  {
    id: "supplierName",
    label: "Supplier Filter",
    type: "text",
    defaultValue: "",
    placeholder: "Filter by supplier name...",
  },
];

export const supplierLedgerReport: ReportModule<any, SupplierLedgerRow> = {
  id: "supplier-ledger",
  title: "Supplier Ledger & Statement of Accounts",
  description: "Complete chronological supplier statement tracking purchase bills, bank/cash payments, debit notes, and running balance payable.",
  category: "supplier",
  permission: "reports.purchase.view",
  menuVisibilityKey: "reports",
  keywords: ["supplier ledger", "vendor ledger", "statement of account", "payables", "supplier balance", "credit statement"],
  defaultSort: { column: "entry_date", direction: "asc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: supplierLedgerFilters,
  columns: supplierLedgerColumns,
  runQuery: async (params) =>
    runServerReport<SupplierLedgerRow>("supplier-ledger", {
      ...params,
      searchQuery: params.searchQuery || params.filters.supplierName || undefined,
    }),
};
