import { readTaxReconciliation } from "../data/serverReports";

const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/**
 * Validates Indian GSTIN using format regex and official Luhn Mod-36 checksum algorithm.
 */
export function validateGstinChecksum(gstin: string): { valid: boolean; reason?: string } {
  if (!gstin || typeof gstin !== "string") {
    return { valid: false, reason: "GSTIN is required" };
  }

  const clean = gstin.trim().toUpperCase();
  if (clean.length !== 15) {
    return { valid: false, reason: `Invalid GSTIN length (${clean.length} chars, expected 15)` };
  }

  const gstinRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
  if (!gstinRegex.test(clean)) {
    return { valid: false, reason: "GSTIN does not match standard 15-character format (State + PAN + Entity + Z + Checksum)" };
  }

  // Calculate Luhn Mod-36 checksum
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const char = clean[i];
    const codePoint = GSTIN_CHARS.indexOf(char);
    if (codePoint === -1) {
      return { valid: false, reason: `Invalid character '${char}' in GSTIN` };
    }
    const factor = (i % 2 === 0) ? 1 : 2;
    const product = codePoint * factor;
    const quotient = Math.floor(product / 36);
    const remainder = product % 36;
    sum += quotient + remainder;
  }

  const checkCode = (36 - (sum % 36)) % 36;
  const expectedChar = GSTIN_CHARS[checkCode];
  const actualChar = clean[14];

  if (expectedChar !== actualChar) {
    return {
      valid: false,
      reason: `Checksum digit mismatch: expected '${expectedChar}', got '${actualChar}'`,
    };
  }

  return { valid: true };
}

export interface TaxAnomaly {
  invoice_id: string;
  invoice_number: string;
  invoice_date: string;
  anomaly_type:
    | "TOTAL_MISMATCH"
    | "TAX_HEAD_MISMATCH"
    | "PLACE_OF_SUPPLY_MISMATCH"
    | "INVALID_GSTIN"
    | "STATE_CODE_MISMATCH"
    | "MISSING_HSN"
    | "INVALID_GST_RATE";
  severity: "error" | "warning";
  description: string;
  expected?: string | number;
  actual?: string | number;
}

export interface TaxReconciliationReport {
  generated_at: string;
  period: { startDate: string; endDate: string };
  total_invoices_audited: number;
  clean_invoices_count: number;
  anomalies_count: number;
  financial_summary: {
    total_taxable: number;
    total_cgst: number;
    total_sgst: number;
    total_igst: number;
    total_cess: number;
    total_tax: number;
    total_round_off: number;
    total_grand: number;
  };
  anomalies: TaxAnomaly[];
}

export class TaxReconciliationService {
  /**
   * Run the statutory GST audit over the store's invoices in a date range. The store
   * runs it over its own rows, so a bill from any counter is audited and an unreachable
   * store is a failed read rather than a clean book.
   */
  async runAudit(startDate: string, endDate: string, storeStateCode = "32"): Promise<TaxReconciliationReport> {
    const answer = await readTaxReconciliation({ startDate, endDate }, storeStateCode);

    return {
      generated_at: answer.generatedAt,
      period: { startDate: answer.startDate, endDate: answer.endDate },
      total_invoices_audited: answer.totalInvoicesAudited,
      clean_invoices_count: answer.cleanInvoicesCount,
      anomalies_count: answer.anomaliesCount,
      financial_summary: {
        total_taxable: answer.financialSummary.totalTaxable,
        total_cgst: answer.financialSummary.totalCgst,
        total_sgst: answer.financialSummary.totalSgst,
        total_igst: answer.financialSummary.totalIgst,
        total_cess: answer.financialSummary.totalCess,
        total_tax: answer.financialSummary.totalTax,
        total_round_off: answer.financialSummary.totalRoundOff,
        total_grand: answer.financialSummary.totalGrand,
      },
      anomalies: answer.anomalies.map((row) => ({
        invoice_id: row.invoiceId,
        invoice_number: row.invoiceNumber,
        invoice_date: row.invoiceDate,
        anomaly_type: row.anomalyType as TaxAnomaly["anomaly_type"],
        severity: row.severity,
        description: row.description,
        expected: row.expected,
        actual: row.actual,
      })),
    };
  }
}

export const taxReconciliationService = new TaxReconciliationService();
