import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface DoctorPrescriptionRow {
  doctor_name: string;
  doctor_reg_no?: string;
  prescription_count: number;
  patient_count: number;
  total_units_dispensed: number;
  total_value: number;
  avg_prescription_value: number;
}

export const doctorPrescriptionColumns: ReportColumn<DoctorPrescriptionRow>[] = [
  {
    id: "doctor_name",
    header: "Prescribing Doctor",
    accessor: (r) => r.doctor_name,
    align: "left",
    width: 220,
    isDefaultVisible: true,
    canHide: false,
    canSort: true,
  },
  {
    id: "doctor_reg_no",
    header: "Medical Reg No",
    accessor: (r) => r.doctor_reg_no || "-",
    align: "center",
    width: 140,
    isDefaultVisible: true,
  },
  {
    id: "prescription_count",
    header: "Rx Count",
    accessor: (r) => r.prescription_count,
    align: "center",
    width: 100,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "patient_count",
    header: "Distinct Patients",
    accessor: (r) => r.patient_count,
    align: "center",
    width: 130,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "total_units_dispensed",
    header: "Units Dispensed",
    accessor: (r) => r.total_units_dispensed,
    align: "right",
    width: 125,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "total_value",
    header: "Dispensed Value (₹)",
    accessor: (r) => r.total_value,
    align: "right",
    width: 140,
    format: "currency",
    isDefaultVisible: true,
    canHide: false,
    totalType: "sum",
    canSort: true,
  },
  {
    id: "avg_prescription_value",
    header: "Avg Rx Value (₹)",
    accessor: (r) => r.avg_prescription_value,
    align: "right",
    width: 130,
    format: "currency",
    isDefaultVisible: true,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const doctorPrescriptionFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Prescription Period",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
];

export const doctorPrescriptionReport: ReportModule<any, DoctorPrescriptionRow> = {
  id: "doctor-prescription-report",
  title: "Doctor-Wise Prescription & Referral Analysis",
  description: "Tracks prescription volumes, patient counts, and medicine sales value dispensed per prescribing practitioner.",
  category: "pharmacy",
  permission: "reports.pharmacy.view",
  menuVisibilityKey: "reports",
  keywords: ["doctor", "prescription", "rx", "referral", "physician", "dispensed medicines"],
  defaultSort: { column: "total_value", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: doctorPrescriptionFilters,
  columns: doctorPrescriptionColumns,
  runQuery: async (params) =>
    runServerReport<DoctorPrescriptionRow>("doctor-prescription-report", params),
};
