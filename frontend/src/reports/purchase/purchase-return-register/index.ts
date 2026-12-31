import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface PurchaseReturnRow {
  debit_note_no: string;
  return_date: string;
  supplier_name: string;
  supplier_gstin?: string;
  original_bill_no: string;
  taxable_value: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_tax: number;
  grand_total: number;
  return_reason?: string;
  settlement_status: "pending" | "adjusted" | "refunded";
}

export const purchaseReturnColumns: ReportColumn<PurchaseReturnRow>[] = [
  {
    id: "debit_note_no",
    header: "Debit Note No",
    accessor: (r) => r.debit_note_no,
    align: "left",
    width: 130,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "return_date",
    header: "Date",
    accessor: (r) => r.return_date,
    align: "center",
    width: 95,
    format: "date",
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
    canSort: true,
  },
  {
    id: "original_bill_no",
    header: "Original Bill No",
    accessor: (r) => r.original_bill_no || "-",
    align: "left",
    width: 130,
    isDefaultVisible: true,
  },
  {
    id: "supplier_gstin",
    header: "Supplier GSTIN",
    accessor: (r) => r.supplier_gstin || "-",
    align: "center",
    width: 140,
    isDefaultVisible: false,
  },
  {
    id: "taxable_value",
    header: "Taxable Value (₹)",
    accessor: (r) => r.taxable_value,
    align: "right",
    width: 125,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "cgst_amount",
    header: "CGST (₹)",
    accessor: (r) => r.cgst_amount,
    align: "right",
    width: 95,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "sgst_amount",
    header: "SGST (₹)",
    accessor: (r) => r.sgst_amount,
    align: "right",
    width: 95,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "igst_amount",
    header: "IGST (₹)",
    accessor: (r) => r.igst_amount,
    align: "right",
    width: 95,
    format: "currency",
    isDefaultVisible: false,
    totalType: "sum",
  },
  {
    id: "total_tax",
    header: "Tax Reversal (₹)",
    accessor: (r) => r.total_tax,
    align: "right",
    width: 120,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "grand_total",
    header: "Debit Total (₹)",
    accessor: (r) => r.grand_total,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "settlement_status",
    header: "Settlement",
    accessor: (r) => (r.settlement_status === "pending" ? "NOT ADJUSTED" : r.settlement_status.toUpperCase()),
    align: "center",
    width: 110,
    format: "badge",
    badgeStyle: (val) => {
      if (val === "ADJUSTED") return "success";
      if (val === "REFUNDED") return "info";
      return "warning";
    },
    isDefaultVisible: true,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const purchaseReturnFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Return Period",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
];

export const purchaseReturnRegisterReport: ReportModule<any, PurchaseReturnRow> = {
  id: "purchase-return-register",
  title: "Purchase Return & Debit Note Register",
  description: "Record of goods returned to suppliers, debit notes issued, ITC reversals, and pending ledger balance adjustments.",
  category: "purchase",
  permission: "reports.purchase.view",
  menuVisibilityKey: "reports",
  keywords: ["purchase return", "debit note", "supplier return", "stock return", "damaged return", "expiry return"],
  defaultSort: { column: "return_date", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: purchaseReturnFilters,
  columns: purchaseReturnColumns,
  runQuery: async (params) =>
    runServerReport<PurchaseReturnRow>("purchase-return-register", params),
};
