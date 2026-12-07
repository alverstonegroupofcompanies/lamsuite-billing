import { readTillReport } from "../../data/serverTillReports";
import { universalExporter, type ExportFormat, type ExportResult } from "./exporter";
import { documentPlaceOfSupply, stateCodeOf } from "../../gst/stateCodes";

/**
 * TAX-03: where a sale was supplied and whether that crosses a state line, judged
 * against the store that issued it — never against Kerala.
 */
export function gstr1PlaceOfSupply(
  inv: { place_of_supply?: string | null; customer_gstin?: string | null; store_state_code?: string | null },
  storeState?: string | null
): { pos: string; isInterState: boolean } {
  const home = stateCodeOf(inv.store_state_code) ?? stateCodeOf(storeState) ?? "32";
  const pos = documentPlaceOfSupply(inv.place_of_supply, inv.customer_gstin, home);
  return { pos, isInterState: stateCodeOf(pos) !== home };
}

export interface Gstr1SummaryData {
  b2b: any[];
  b2cl: any[];
  b2cs: any[];
  cdnr: any[];
  hsnSummary: any[];
  docsSummary: any[];
}

export class GstStatutoryExporter {
  /**
   * Compile and export GSTR-1 in statutory format from the server's gstr1-summary report.
   */
  async exportGstr1(
    fromDate: string,
    toDate: string,
    format: ExportFormat = "excel"
  ): Promise<ExportResult> {
    const res = await readTillReport<any>("gstr1-summary", {
      from: fromDate,
      to: toDate,
      pageSize: 500,
    });

    const columns = [
      { key: "section_table", label: "GSTR-1 Table" },
      { key: "recipient_gstin", label: "GSTIN/UIN of Recipient" },
      { key: "recipient_name", label: "Receiver Name" },
      { key: "document_number", label: "Invoice Number" },
      { key: "document_date", label: "Invoice Date" },
      { key: "total_invoice_value", label: "Invoice Value (₹)", format: "currency" as const },
      { key: "place_of_supply", label: "Place Of Supply" },
      { key: "rate", label: "Rate (%)" },
      { key: "taxable_value", label: "Taxable Value (₹)", format: "currency" as const },
      { key: "cgst", label: "CGST (₹)", format: "currency" as const },
      { key: "sgst", label: "SGST (₹)", format: "currency" as const },
      { key: "igst", label: "IGST (₹)", format: "currency" as const },
    ];

    return await universalExporter.exportData({
      fileName: `GSTR-1_${fromDate}_to_${toDate}`,
      format,
      title: `GSTR-1 Outward Supplies (${fromDate} to ${toDate})`,
      columns,
      rows: res.rows,
      orientation: "landscape",
    });
  }

  /**
   * Export GSTR-2 Purchase Register from the server's gstr-2-itc report.
   */
  async exportPurchaseRegister(
    fromDate: string,
    toDate: string,
    format: ExportFormat = "excel"
  ): Promise<ExportResult> {
    const res = await readTillReport<any>("gstr-2-itc", {
      from: fromDate,
      to: toDate,
      pageSize: 500,
    });

    const columns = [
      { key: "supplier_gstin", label: "Supplier GSTIN" },
      { key: "supplier_name", label: "Supplier Name" },
      { key: "invoice_number", label: "Supplier Invoice No" },
      { key: "invoice_date", label: "Invoice Date" },
      { key: "total_invoice_value", label: "Invoice Total (₹)", format: "currency" as const },
      { key: "taxable_value", label: "Taxable Value (₹)", format: "currency" as const },
      { key: "total_tax", label: "Total GST (₹)", format: "currency" as const },
      { key: "itc_eligibility", label: "ITC Eligibility" },
    ];

    return await universalExporter.exportData({
      fileName: `Purchase_Register_${fromDate}_to_${toDate}`,
      format,
      title: `Purchase Register & Inward ITC (${fromDate} to ${toDate})`,
      columns,
      rows: res.rows,
      orientation: "landscape",
    });
  }

  /**
   * Export HSN Summary Table from the server's hsn-summary report.
   */
  async exportHsnSummary(
    fromDate: string,
    toDate: string,
    format: ExportFormat = "excel"
  ): Promise<ExportResult> {
    const res = await readTillReport<any>("hsn-summary", {
      from: fromDate,
      to: toDate,
      pageSize: 500,
    });

    const columns = [
      { key: "hsn_code", label: "HSN / SAC Code" },
      { key: "description", label: "Description" },
      { key: "uqc", label: "UQC" },
      { key: "total_qty", label: "Total Quantity", format: "number" as const },
      { key: "taxable_value", label: "Taxable Value (₹)", format: "currency" as const },
      { key: "central_tax", label: "CGST (₹)", format: "currency" as const },
      { key: "state_tax", label: "SGST (₹)", format: "currency" as const },
      { key: "integrated_tax", label: "IGST (₹)", format: "currency" as const },
      { key: "total_value", label: "Total Value (₹)", format: "currency" as const },
    ];

    return await universalExporter.exportData({
      fileName: `HSN_Summary_${fromDate}_to_${toDate}`,
      format,
      title: `HSN / SAC Outward Supplies Summary (${fromDate} to ${toDate})`,
      columns,
      rows: res.rows,
      orientation: "landscape",
    });
  }
}

export const gstStatutoryExporter = new GstStatutoryExporter();
