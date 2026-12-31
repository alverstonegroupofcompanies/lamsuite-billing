import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface StockMovementLedgerRow {
  date: string;
  product_id: string;
  product_name: string;
  batch_no: string;
  voucher_type: "SALE" | "PURCHASE" | "SALES RETURN" | "PURCHASE RETURN" | "ADJUSTMENT";
  voucher_no: string;
  party_name?: string;
  inward_qty: number;
  outward_qty: number;
  unit_rate: number;
  total_value: number;
}

export const stockMovementLedgerColumns: ReportColumn<StockMovementLedgerRow>[] = [
  {
    id: "date",
    header: "Date",
    accessor: (r) => r.date,
    align: "center",
    width: 100,
    isDefaultVisible: true,
    canSort: true,
  },
  {
    id: "product_name",
    header: "Product / Medicine",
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
    width: 105,
    isDefaultVisible: true,
  },
  {
    id: "voucher_type",
    header: "Movement",
    accessor: (r) => r.voucher_type,
    align: "center",
    width: 130,
    format: "badge",
    badgeStyle: (val) => {
      if (val === "PURCHASE" || val === "SALES RETURN") return "success";
      if (val === "SALE" || val === "PURCHASE RETURN") return "info";
      return "neutral";
    },
    isDefaultVisible: true,
  },
  {
    id: "voucher_no",
    header: "Doc / Bill No",
    accessor: (r) => r.voucher_no,
    align: "left",
    width: 125,
    isDefaultVisible: true,
  },
  {
    id: "party_name",
    header: "Customer / Supplier",
    accessor: (r) => r.party_name || "-",
    align: "left",
    width: 170,
    isDefaultVisible: true,
  },
  {
    id: "inward_qty",
    header: "Inward (+)",
    accessor: (r) => r.inward_qty || "",
    align: "right",
    width: 95,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "outward_qty",
    header: "Outward (-)",
    accessor: (r) => r.outward_qty || "",
    align: "right",
    width: 95,
    format: "number",
    isDefaultVisible: true,
    totalType: "sum",
  },
  {
    id: "unit_rate",
    header: "Rate (₹)",
    accessor: (r) => r.unit_rate,
    align: "right",
    width: 95,
    format: "currency",
    isDefaultVisible: true,
  },
  {
    id: "total_value",
    header: "Total Value (₹)",
    accessor: (r) => r.total_value,
    align: "right",
    width: 120,
    format: "currency",
    isDefaultVisible: true,
    totalType: "sum",
    canSort: true,
  },
];

const today = storeToday();
const startOfMonth = `${today.slice(0, 7)}-01`;

export const stockMovementLedgerFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Movement Period",
    type: "date-range",
    defaultValue: { startDate: startOfMonth, endDate: today },
    required: true,
  },
  {
    id: "movementType",
    label: "Movement Type",
    type: "select",
    defaultValue: "all",
    options: [
      { label: "All Movements", value: "all" },
      { label: "Sales (Outward)", value: "SALE" },
      { label: "Purchases (Inward)", value: "PURCHASE" },
      { label: "Sales Returns (Inward)", value: "SALES RETURN" },
      { label: "Purchase Returns (Outward)", value: "PURCHASE RETURN" },
    ],
  },
];

export const stockMovementLedgerReport: ReportModule<any, StockMovementLedgerRow> = {
  id: "stock-movement-ledger",
  title: "Stock Movement & Inventory Transaction Audit",
  description: "Detailed chronological ledger tracking all inward, outward, and return inventory movements at batch and voucher level.",
  category: "inventory",
  permission: "reports.inventory.view",
  menuVisibilityKey: "reports",
  keywords: ["stock movement", "inventory ledger", "audit trail", "inward outward", "batch transactions"],
  defaultSort: { column: "date", direction: "desc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: stockMovementLedgerFilters,
  columns: stockMovementLedgerColumns,
  runQuery: async (params) =>
    runServerReport<StockMovementLedgerRow>("stock-movement-ledger", params, {
      movement_type: params.filters.movementType || "all",
    }),
};
