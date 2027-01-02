import { storeToday } from "../../../lib/dateTimeUtils";
import type { ReportModule, ReportColumn, ReportFilterDef } from "../../types";
import { runServerReport } from "../../../lib/data/serverTillReports";

export interface StockStatementRow {
  product_id: string;
  product_name: string;
  batch_no: string;
  opening_qty: number;
  purchased_qty: number;
  sales_return_qty: number;
  sold_qty: number;
  purchase_return_qty: number;
  transfer_qty: number;
  adjustment_qty: number;
  closing_qty: number;
}

export const stockStatementColumns: ReportColumn<StockStatementRow>[] = [
  { id: "product_name", header: "Product / Medicine", accessor: (r) => r.product_name, align: "left", width: 220, isDefaultVisible: true, canHide: false, canSort: true },
  { id: "batch_no", header: "Batch No", accessor: (r) => r.batch_no || "-", align: "center", width: 105, isDefaultVisible: true, canSort: true },
  { id: "opening_qty", header: "Opening", accessor: (r) => r.opening_qty, align: "right", width: 90, format: "number", isDefaultVisible: true, canSort: true, totalType: "sum" },
  { id: "purchased_qty", header: "Purchased", accessor: (r) => r.purchased_qty, align: "right", width: 90, format: "number", isDefaultVisible: true, canSort: true, totalType: "sum" },
  { id: "sales_return_qty", header: "Sales Return", accessor: (r) => r.sales_return_qty, align: "right", width: 90, format: "number", isDefaultVisible: true, canSort: true, totalType: "sum" },
  { id: "sold_qty", header: "Sold", accessor: (r) => r.sold_qty, align: "right", width: 90, format: "number", isDefaultVisible: true, canSort: true, totalType: "sum" },
  { id: "purchase_return_qty", header: "Purchase Return", accessor: (r) => r.purchase_return_qty, align: "right", width: 90, format: "number", isDefaultVisible: true, canSort: true, totalType: "sum" },
  { id: "transfer_qty", header: "Transfer (+/-)", accessor: (r) => r.transfer_qty, align: "right", width: 90, format: "number", isDefaultVisible: true, canSort: true, totalType: "sum" },
  { id: "adjustment_qty", header: "Adjusted (+/-)", accessor: (r) => r.adjustment_qty, align: "right", width: 90, format: "number", isDefaultVisible: true, canSort: true, totalType: "sum" },
  { id: "closing_qty", header: "Closing", accessor: (r) => r.closing_qty, align: "right", width: 90, format: "number", isDefaultVisible: true, canSort: true, totalType: "sum" },
];

const today = storeToday();

export const stockStatementFilters: ReportFilterDef[] = [
  {
    id: "date_range",
    label: "Statement Period",
    type: "date-range",
    defaultValue: { startDate: `${today.slice(0, 7)}-01`, endDate: today },
    required: true,
  },
];

export const stockStatementReport: ReportModule<any, StockStatementRow> = {
  id: "stock-statement",
  title: "Stock Statement (Opening & Closing)",
  description: "Opening quantity, movements and closing quantity of each batch for a period.",
  category: "inventory",
  permission: "reports.inventory.view",
  menuVisibilityKey: "reports",
  keywords: ["opening stock", "closing stock", "stock statement", "monthly stock"],
  defaultSort: { column: "product_name", direction: "asc" },
  supportedPrintLayouts: ["a4", "dot-matrix"],
  exportFormats: ["csv", "excel", "pdf"],
  filters: stockStatementFilters,
  columns: stockStatementColumns,
  runQuery: async (params) => runServerReport<StockStatementRow>("stock-statement", params),
};
