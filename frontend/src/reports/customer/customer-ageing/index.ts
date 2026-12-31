import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface CustomerAgeingRow {
  customer_id: string;
  customer_name: string;
  phone: string;
  days_0_to_30: number;
  days_31_to_60: number;
  days_61_plus: number;
  total_outstanding: number;
  invoice_count: number;
  last_invoice_date: string;
}

export const customerAgeingColumns: ReportColumn<CustomerAgeingRow>[] = [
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
    accessor: (r) => r.phone || "-",
    align: "center",
    width: 130,
    isDefaultVisible: true,
  },
  {
    id: "days_0_to_30",
    header: "0-30 Days (₹)",
    accessor: (r) => r.days_0_to_30,
    align: "right",
    width: 120,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "days_31_to_60",
    header: "31-60 Days (₹)",
    accessor: (r) => r.days_31_to_60,
    align: "right",
    width: 120,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "days_61_plus",
    header: "61+ Days Overdue (₹)",
    accessor: (r) => r.days_61_plus,
    align: "right",
    width: 150,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "total_outstanding",
    header: "Total Due (₹)",
    accessor: (r) => r.total_outstanding,
    align: "right",
    width: 140,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "invoice_count",
    header: "Bills Due",
    accessor: (r) => r.invoice_count,
    align: "center",
    width: 90,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "last_invoice_date",
    header: "Last Bill Date",
    accessor: (r) => r.last_invoice_date,
    align: "center",
    width: 110,
    isDefaultVisible: true,
    canSort: true,
  },
];

const today = storeToday();

export const customerAgeingFilters: ReportFilterDef[] = [
  {
    id: "asOfDate",
    label: "As of Date",
    type: "date",
    defaultValue: today,
    required: true,
  },
];

export const customerAgeingReport: ReportModule<any, CustomerAgeingRow> = {
  id: "customer-ageing",
  title: "Customer Receivables & Ageing",
  description: "Outstanding customer balances segmented into 0-30, 31-60, and 61+ day ageing buckets.",
  category: "customer",
  permission: "reports.customer.view",
  menuVisibilityKey: "reports",
  keywords: ["customer", "ageing", "outstanding", "udhari", "due", "receivables", "credit"],
  defaultSort: { column: "total_outstanding", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: customerAgeingFilters,
  columns: customerAgeingColumns,
  runQuery: async (params) => {
    const asOf = String(params.filters.asOfDate || today);
    return runServerReport<CustomerAgeingRow>("customer-ageing", {
      ...params,
      filters: { startDate: asOf, endDate: asOf, ...params.filters },
    });
  },
};
