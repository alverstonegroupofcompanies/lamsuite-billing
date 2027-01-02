import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface GstSlabRow {
  rate_label: string; // "0% (Exempt)", "5%", "12%", "18%", "28%"
  tax_rate: number;
  outward_taxable: number;
  outward_cgst: number;
  outward_sgst: number;
  outward_igst: number;
  total_output_tax: number;
  inward_taxable: number;
  inward_cgst: number;
  inward_sgst: number;
  inward_igst: number;
  total_input_tax: number;
  net_tax_payable: number;
}

export const gstSlabColumns: ReportColumn<GstSlabRow>[] = [
  {
    id: "rate_label",
    header: "GST Slab Rate",
    accessor: (r) => r.rate_label,
    align: "center",
    width: 120,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "outward_taxable",
    header: "Sales Taxable (₹)",
    accessor: (r) => r.outward_taxable,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "total_output_tax",
    header: "Output Tax (₹)",
    accessor: (r) => r.total_output_tax,
    align: "right",
    width: 120,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "inward_taxable",
    header: "Purchase Taxable (₹)",
    accessor: (r) => r.inward_taxable,
    align: "right",
    width: 140,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "total_input_tax",
    header: "Input Tax (₹)",
    accessor: (r) => r.total_input_tax,
    align: "right",
    width: 120,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "net_tax_payable",
    header: "Net Tax Payable (₹)",
    accessor: (r) => r.net_tax_payable,
    align: "right",
    width: 140,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

/** Standard GST slabs, pre-seeded so an empty period still prints the familiar rate table. */
const SLABS = [0, 5, 12, 18, 28, 40];

const slabRow = (rate: number): GstSlabRow => ({
  rate_label: rate === 0 ? "0% (Nil / Exempt)" : `${rate}%`,
  tax_rate: rate,
  outward_taxable: 0,
  outward_cgst: 0,
  outward_sgst: 0,
  outward_igst: 0,
  total_output_tax: 0,
  inward_taxable: 0,
  inward_cgst: 0,
  inward_sgst: 0,
  inward_igst: 0,
  total_input_tax: 0,
  net_tax_payable: 0,
});

export const gstSlabFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Accounting Period",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
];

/** The slab bucket for a rate, created on demand so an off-slab rate still reports. */
const atSlab = (slabMap: Map<number, GstSlabRow>, rate: number): GstSlabRow => {
  let row = slabMap.get(rate);
  if (!row) {
    row = slabRow(rate);
    slabMap.set(rate, row);
  }
  return row;
};

export const gstSlabReport: ReportModule<any, GstSlabRow> = {
  id: "gst-slab-report",
  title: "GST Rate Slab-wise Tax Analysis",
  description: "Comparative GST slab breakdown (0%, 5%, 12%, 18%, 28%, 40%) analyzing Output tax collected against Input tax paid, with each bill's supplier charges placed on their own slab beside its goods.",
  category: "gst",
  permission: "reports.gst.view",
  menuVisibilityKey: "reports",
  keywords: ["gst slabs", "tax rates", "5%", "12%", "18%", "output tax", "input tax", "tax analysis", "charges"],
  defaultSort: { column: "tax_rate", direction: "asc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: gstSlabFilters,
  columns: gstSlabColumns,
  runQuery: async (params) =>
    runServerReport<GstSlabRow>("gst-slab-report", params),
};
