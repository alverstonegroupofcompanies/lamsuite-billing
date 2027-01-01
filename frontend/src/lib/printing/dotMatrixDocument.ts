import { dotMatrixRenderer, DotMatrixOptions, resolveDotMatrixColumns } from "./dotMatrixRenderer";
import { getDotMatrixColumns, getPaperWidthFromSize, PrinterProfileConfig, PaperSize } from "./printerManagerService";
import type { InvoicePrintData, CreditNotePrintData, DebitNotePrintData } from "./printingEngine";

/**
 * The column width of a dot matrix document. The preview, the printer, the PDF and the hex dump
 * all read it from here, so what is shown is what prints. CPI changes the character size only.
 */
export function dotMatrixColumnsFor(paperSize: PaperSize, customWidthInches?: number): number {
  if (paperSize === "dot_matrix_custom") {
    return resolveDotMatrixColumns({ paperWidth: customWidthInches });
  }
  return getDotMatrixColumns(paperSize);
}

export interface DotMatrixDocumentSettings {
  profile?: PrinterProfileConfig | null;
  printerCarriageColumns?: number;
  customWidthInches?: number;
  isDuplicate?: boolean;
  copyMarker?: string;
  showHsnSummary?: boolean;
  showDoctorPatient?: boolean;
  showDrugLicenses?: boolean;
  showTerms?: boolean;
}

export function buildDotMatrixDocument(
  docType: string,
  data: any,
  paperSize: PaperSize,
  settings: DotMatrixDocumentSettings
): { text: string; options: DotMatrixOptions } {
  const { profile } = settings;
  const options: DotMatrixOptions = {
    columns: dotMatrixColumnsFor(paperSize, settings.customWidthInches),
    printerCarriageColumns: settings.printerCarriageColumns,
    autoCenterPaper: profile?.dotMatrixAutoCenter ?? true,
    paperWidth: getPaperWidthFromSize(
      paperSize,
      paperSize === "dot_matrix_custom" ? settings.customWidthInches : undefined
    ),
    linesPerPage: profile?.linesPerPage ?? 66,
    commandSet: profile?.dotMatrixCommandSet || "esc_p",
    endOfJobAction: profile?.endOfJobAction || "stop_immediately",
    feedLinesForTearOff: profile?.feedLinesForTearOff ?? 0,
    cpi: profile?.dotMatrixPitch || "10cpi",
    doubleStrikeCarbon: profile?.doubleStrikeCarbon || false,
    prePrintedStationery: profile?.prePrintedStationery || false,
    leftMarginSpaces: profile?.leftMarginSpaces || 0,
    topMarginLines: profile?.topMarginLines || 0,
    isDuplicate: settings.isDuplicate,
    copyMarker: settings.copyMarker === "None" ? undefined : settings.copyMarker,
    showHsnSummary: settings.showHsnSummary,
    showDoctorPatient: settings.showDoctorPatient,
    showDrugLicenses: settings.showDrugLicenses,
    showTerms: settings.showTerms,
    currencyPrefix: "Rs.",
  };

  let text: string;
  switch (docType) {
    case "sales_return":
    case "credit_note":
    case "customer_debit_note":
      text = dotMatrixRenderer.renderCreditNote(data as CreditNotePrintData, options);
      break;
    case "purchase_return":
    case "debit_note":
      text = dotMatrixRenderer.renderDebitNote(data as DebitNotePrintData, options);
      break;
    default:
      text = dotMatrixRenderer.renderInvoice(data as InvoicePrintData, options);
  }
  return { text, options };
}
