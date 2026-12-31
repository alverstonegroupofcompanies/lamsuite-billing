import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface PatientHistoryRow {
  date: string;
  patient_name: string;
  phone: string;
  product_name: string;
  batch_no: string;
  expiry_date: string;
  qty: number;
  doctor_name: string;
  invoice_number: string;
  amount: number;
}

export const patientHistoryColumns: ReportColumn<PatientHistoryRow>[] = [
  {
    id: "date",
    header: "Date",
    accessor: (r) => r.date,
    align: "center",
    width: 95,
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "patient_name",
    header: "Patient Name",
    accessor: (r) => r.patient_name,
    align: "left",
    width: 170,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "phone",
    header: "Mobile",
    accessor: (r) => r.phone || "-",
    align: "center",
    width: 110,
    isDefaultVisible: true,
  },
  {
    id: "product_name",
    header: "Medicine Dispensed",
    accessor: (r) => r.product_name,
    align: "left",
    width: 200,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "batch_no",
    header: "Batch No",
    accessor: (r) => r.batch_no || "-",
    align: "center",
    width: 100,
    isDefaultVisible: true,
  },
  {
    id: "expiry_date",
    header: "Exp Date",
    accessor: (r) => r.expiry_date || "-",
    align: "center",
    width: 90,
    isDefaultVisible: true,
  },
  {
    id: "qty",
    header: "Units",
    accessor: (r) => r.qty,
    align: "right",
    width: 80,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "doctor_name",
    header: "Prescribed By",
    accessor: (r) => r.doctor_name || "-",
    align: "left",
    width: 160,
    isDefaultVisible: true,
  },
  {
    id: "invoice_number",
    header: "Bill No",
    accessor: (r) => r.invoice_number,
    align: "left",
    width: 110,
    isDefaultVisible: true,
  },
  {
    id: "amount",
    header: "Total (₹)",
    accessor: (r) => r.amount,
    align: "right",
    width: 110,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const patientHistoryFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Dispensing Period",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
  {
    id: "patientSearch",
    label: "Patient Search",
    type: "text",
    defaultValue: "",
    placeholder: "Search patient name or mobile...",
  },
];

export const patientHistoryReport: ReportModule<any, PatientHistoryRow> = {
  id: "patient-history",
  title: "Patient Medication History & Chronic Refill Log",
  description: "Detailed chronological clinical dispensing audit tracking patient medications, batch numbers, dosage quantities, and prescribing doctors.",
  category: "pharmacy",
  permission: "reports.pharmacy.view",
  menuVisibilityKey: "reports",
  keywords: ["patient history", "chronic refill", "medication history", "patient record", "dispensing log", "clinical"],
  defaultSort: { column: "date", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: patientHistoryFilters,
  columns: patientHistoryColumns,
  runQuery: async (params) =>
    runServerReport<PatientHistoryRow>("patient-history", params, {
      patient: params.filters.patientSearch || undefined,
    }),
};
