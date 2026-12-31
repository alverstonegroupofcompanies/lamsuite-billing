import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface Gstr2ItcRow {
  supplier_gstin: string;
  supplier_name: string;
  invoice_number: string;
  invoice_date: string;
  invoice_type: "Regular" | "Debit Note" | "RCM";
  taxable_value: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_tax: number;
  total_invoice_value: number;
  itc_eligibility: "eligible" | "ineligible" | "blocked";
  rcm_applicable: boolean;
  charge_taxable: number;
  charge_tax: number;
  charge_claimable_tax: number;
  charge_refused_tax: number;
  charge_rcm_tax: number;
  separately_paid_taxable: number;
  separately_paid_tax: number;
  charge_heads: string;
}

export const gstr2ItcColumns: ReportColumn<Gstr2ItcRow>[] = [
  {
    id: "supplier_gstin",
    header: "Supplier GSTIN",
    accessor: (r) => r.supplier_gstin || "URP (Unregistered)",
    align: "center",
    width: 140,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "supplier_name",
    header: "Supplier Trade Name",
    accessor: (r) => r.supplier_name,
    align: "left",
    width: 200,
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "invoice_number",
    header: "Invoice / Bill No",
    accessor: (r) => r.invoice_number,
    align: "left",
    width: 125,
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "invoice_date",
    header: "Date",
    accessor: (r) => r.invoice_date,
    align: "center",
    width: 95,
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "invoice_type",
    header: "Doc Type",
    accessor: (r) => r.invoice_type,
    align: "center",
    width: 100,
    format: "badge",
    badgeStyle: (val) => {
      if (val === "Regular") return "info";
      if (val === "Debit Note") return "warning";
      return "neutral";
    },
    isDefaultVisible: true,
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
  },
  {
    id: "cgst_amount",
    header: "CGST (₹)",
    accessor: (r) => r.cgst_amount,
    align: "right",
    width: 100,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "sgst_amount",
    header: "SGST (₹)",
    accessor: (r) => r.sgst_amount,
    align: "right",
    width: 100,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "igst_amount",
    header: "IGST (₹)",
    accessor: (r) => r.igst_amount,
    align: "right",
    width: 100,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "total_tax",
    header: "Input Tax (₹)",
    accessor: (r) => r.total_tax,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "total_invoice_value",
    header: "Total Bill (₹)",
    accessor: (r) => r.total_invoice_value,
    align: "right",
    width: 125,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "itc_eligibility",
    header: "ITC Status",
    accessor: (r) => r.itc_eligibility.toUpperCase(),
    align: "center",
    width: 110,
    format: "badge",
    badgeStyle: (val) => {
      if (val === "ELIGIBLE") return "success";
      if (val === "BLOCKED") return "danger";
      return "warning";
    },
    isDefaultVisible: true,
  },
  {
    id: "charge_taxable",
    header: "Charges Taxable (₹)",
    accessor: (r) => r.charge_taxable,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "charge_tax",
    header: "Charge Input Tax (₹)",
    accessor: (r) => r.charge_tax,
    align: "right",
    width: 135,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "charge_claimable_tax",
    header: "Claimable Charge Tax (₹)",
    accessor: (r) => r.charge_claimable_tax,
    align: "right",
    width: 150,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "charge_refused_tax",
    header: "Refused Charge Tax (₹)",
    accessor: (r) => r.charge_refused_tax,
    align: "right",
    width: 145,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "charge_rcm_tax",
    header: "Self-paid RCM Tax (₹)",
    accessor: (r) => r.charge_rcm_tax,
    align: "right",
    width: 145,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "separately_paid_taxable",
    header: "Paid Separately Taxable (₹)",
    accessor: (r) => r.separately_paid_taxable,
    align: "right",
    width: 165,
    format: "currency",
    isDefaultVisible: false,
    totalType: "sum",
  },
  {
    id: "separately_paid_tax",
    header: "Paid Separately Tax (₹)",
    accessor: (r) => r.separately_paid_tax,
    align: "right",
    width: 155,
    format: "currency",
    isDefaultVisible: false,
    totalType: "sum",
  },
  {
    id: "charge_heads",
    header: "Charge Heads",
    accessor: (r) => r.charge_heads || "-",
    align: "left",
    width: 260,
    isDefaultVisible: false,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const gstr2ItcFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Inward Period",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
  {
    id: "itcStatus",
    label: "ITC Eligibility",
    type: "select",
    defaultValue: "all",
    options: [
      { label: "All Purchases", value: "all" },
      { label: "Eligible ITC", value: "eligible" },
      { label: "Ineligible ITC", value: "ineligible" },
      { label: "Blocked ITC (Sec 17(5))", value: "blocked" },
    ],
  },
];

export const gstr2ItcReport: ReportModule<any, Gstr2ItcRow> = {
  id: "gstr-2-itc",
  title: "GSTR-2 Inward Input Tax Credit Register",
  description: "Inward purchase tax register for ITC reconciliation, GSTIN matching and Section 17(5) blocked credit, with each bill's supplier charges shown apart from its goods and their input tax split into what is claimable, refused, or self-paid under reverse charge.",
  category: "gst",
  permission: "reports.gst.view",
  menuVisibilityKey: "reports",
  keywords: ["gstr2", "itc", "input tax credit", "supplier gstin", "purchase gst", "reconciliation", "charges", "blocked credit", "rcm"],
  defaultSort: { column: "invoice_date", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: gstr2ItcFilters,
  columns: gstr2ItcColumns,
  runQuery: async (params) =>
    runServerReport<Gstr2ItcRow>("gstr-2-itc", params, {
      itc_eligibility: params.filters.itcStatus || "all",
    }),
};
