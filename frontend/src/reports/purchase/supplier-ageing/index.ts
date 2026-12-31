import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface SupplierAgeingRow {
  supplier_id: string;
  supplier_name: string;
  phone: string;
  days_0_to_30: number;
  days_31_to_60: number;
  days_61_to_90: number;
  days_91_plus: number;
  total_payable: number;
  bill_count: number;
  last_purchase_date: string;
}

export const supplierAgeingColumns: ReportColumn<SupplierAgeingRow>[] = [
  {
    id: "supplier_name",
    header: "Supplier / Distributor",
    accessor: (r) => r.supplier_name,
    align: "left",
    width: 220,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "phone",
    header: "Contact",
    accessor: (r) => r.phone || "-",
    align: "center",
    width: 120,
    isDefaultVisible: true,
  },
  {
    id: "days_0_to_30",
    header: "0-30 Days (₹)",
    accessor: (r) => r.days_0_to_30,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "days_31_to_60",
    header: "31-60 Days (₹)",
    accessor: (r) => r.days_31_to_60,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "days_61_to_90",
    header: "61-90 Days (₹)",
    accessor: (r) => r.days_61_to_90,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "days_91_plus",
    header: "91+ Days Overdue (₹)",
    accessor: (r) => r.days_91_plus,
    align: "right",
    width: 140,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "total_payable",
    header: "Total Payable (₹)",
    accessor: (r) => r.total_payable,
    align: "right",
    width: 140,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "bill_count",
    header: "Invoices Due",
    accessor: (r) => r.bill_count,
    align: "center",
    width: 95,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "last_purchase_date",
    header: "Last Inward Date",
    accessor: (r) => r.last_purchase_date,
    align: "center",
    width: 115,
    format: "date",
    isDefaultVisible: true,
    canSort: true,
  },
];

const today = storeToday();

export const supplierAgeingFilters: ReportFilterDef[] = [
  {
    id: "asOfDate",
    label: "As of Date",
    type: "date",
    defaultValue: today,
    required: true,
  },
];

export const supplierAgeingReport: ReportModule<any, SupplierAgeingRow> = {
  id: "supplier-ageing",
  title: "Supplier Payables & Ageing",
  description: "Accounts payable ageing breakdown (0-30, 31-60, 61-90, 91+ days) for supplier payment scheduling.",
  category: "supplier",
  permission: "reports.purchase.view",
  menuVisibilityKey: "reports",
  keywords: ["supplier", "payables", "ageing", "distributor", "bills due", "credit period", "accounts payable"],
  defaultSort: { column: "total_payable", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: supplierAgeingFilters,
  columns: supplierAgeingColumns,
  runQuery: async (params) => {
    const asOf = String(params.filters.asOfDate || today);
    return runServerReport<SupplierAgeingRow>("supplier-ageing", {
      ...params,
      filters: { startDate: asOf, endDate: asOf, ...params.filters },
    });
  },
};
