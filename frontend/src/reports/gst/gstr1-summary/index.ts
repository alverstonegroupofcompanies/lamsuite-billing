import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface Gstr1TableRow {
  section_table: string; // "Table 4: B2B Invoices" | "Table 5: B2C Large" | "Table 7: B2C Small" | "Table 9: Credit/Debit Notes"
  document_number: string;
  document_date: string;
  recipient_gstin: string;
  recipient_name: string;
  place_of_supply: string;
  rate: number;
  taxable_value: number;
  cgst: number;
  sgst: number;
  igst: number;
  total_invoice_value: number;
}

export const gstr1Columns: ReportColumn<Gstr1TableRow>[] = [
  {
    id: "section_table",
    header: "GSTR-1 Table",
    accessor: (r) => r.section_table,
    align: "left",
    width: 170,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "document_number",
    header: "Invoice / Note No",
    accessor: (r) => r.document_number,
    align: "left",
    width: 130,
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "document_date",
    header: "Date",
    accessor: (r) => r.document_date,
    align: "center",
    width: 95,
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "recipient_gstin",
    header: "GSTIN",
    accessor: (r) => r.recipient_gstin,
    align: "center",
    width: 140,
    isDefaultVisible: true,
  },
  {
    id: "recipient_name",
    header: "Recipient / Trade Name",
    accessor: (r) => r.recipient_name,
    align: "left",
    width: 180,
    isDefaultVisible: true,
  },
  {
    id: "rate",
    header: "GST Rate (%)",
    accessor: (r) => `${r.rate}%`,
    align: "center",
    width: 100,
    isDefaultVisible: true,
  },
  {
    id: "taxable_value",
    header: "Taxable Value (₹)",
    accessor: (r) => r.taxable_value,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "cgst",
    header: "Central Tax (₹)",
    accessor: (r) => r.cgst,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "sgst",
    header: "State Tax (₹)",
    accessor: (r) => r.sgst,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "igst",
    header: "Integrated Tax (₹)",
    accessor: (r) => r.igst,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "total_invoice_value",
    header: "Total Value (₹)",
    accessor: (r) => r.total_invoice_value,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const gstr1Filters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Return Tax Period",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
  {
    id: "section",
    label: "GSTR-1 Section",
    type: "select",
    defaultValue: "all",
    options: [
      { label: "All Sections (4, 5, 7, 9)", value: "all" },
      { label: "Table 4: B2B Invoices", value: "b2b" },
      { label: "Table 5: B2C Large (Interstate > ₹2.5L)", value: "b2c_large" },
      { label: "Table 7: B2C Small", value: "b2c_small" },
      { label: "Table 9: Credit / Debit Notes", value: "notes" },
    ],
  },
];

export const gstr1SummaryReport: ReportModule<any, Gstr1TableRow> = {
  id: "gstr1-summary",
  title: "GSTR-1 Statutory Tax Return",
  description: "Official GST return schedule categorized into Table 4 (B2B), Table 5 (B2CL), Table 7 (B2CS), and Table 9 (CDNR).",
  category: "gst",
  permission: "reports.gst.view",
  menuVisibilityKey: "reports",
  keywords: ["gstr1", "gst", "statutory", "b2b", "b2c", "tax return", "gstin", "table 4", "table 7"],
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: gstr1Filters,
  columns: gstr1Columns,
  runQuery: async (params) =>
    runServerReport<Gstr1TableRow>("gstr1-summary", params, {
      section: params.filters.section || "all",
    }),
};
