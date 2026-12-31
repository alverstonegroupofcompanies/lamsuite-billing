import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface Gstr3bRow {
  section_key: string;
  section_description: string;
  taxable_value: number;
  igst_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  cess_amount: number;
  total_tax: number;
}

export const gstr3bColumns: ReportColumn<Gstr3bRow>[] = [
  {
    id: "section_key",
    header: "Table / Section",
    accessor: (r) => r.section_key,
    align: "left",
    width: 140,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "section_description",
    header: "Nature of Supplies / ITC",
    accessor: (r) => r.section_description,
    align: "left",
    width: 280,
    isDefaultVisible: true,
    canHide: false,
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
  },
  {
    id: "cgst_amount",
    header: "CGST (₹)",
    accessor: (r) => r.cgst_amount,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "sgst_amount",
    header: "SGST (₹)",
    accessor: (r) => r.sgst_amount,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "igst_amount",
    header: "IGST (₹)",
    accessor: (r) => r.igst_amount,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "cess_amount",
    header: "Cess (₹)",
    accessor: (r) => r.cess_amount,
    align: "right",
    width: 90,
    format: "currency",
    isDefaultVisible: false,
    totalType: "sum",
  },
  {
    id: "total_tax",
    header: "Total Tax (₹)",
    accessor: (r) => r.total_tax,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const gstr3bFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Return Period",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
];

export const gstr3bSummaryReport: ReportModule<any, Gstr3bRow> = {
  id: "gstr-3b-summary",
  title: "GSTR-3B Monthly Return Summary",
  description: "Statutory GSTR-3B monthly return computation comparing Table 3.1 Outward Tax liability against Table 4 Inward Eligible ITC, with each supplier-bill charge placed in the section its own eligibility and reverse-charge flag decide.",
  category: "gst",
  permission: "reports.gst.view",
  menuVisibilityKey: "reports",
  keywords: ["gstr3b", "gst return", "itc", "tax liability", "statutory", "table 3.1", "table 4", "bill charges", "rcm"],
  defaultSort: { column: "section_key", direction: "asc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: gstr3bFilters,
  columns: gstr3bColumns,
  runQuery: async (params) =>
    runServerReport<Gstr3bRow>("gstr-3b-summary", params),
};
