import { afterEach, describe, expect, it, vi } from "vitest";
import { sqliteStorage } from "../db/sqliteStorage";
import { taxReconciliationService, validateGstinChecksum } from "./taxReconciliationService";

/**
 * T3.6 / ONL-001 — the statutory audit is the store's, run over the store's own invoices.
 *
 * The till used to audit its copies of `invoices`/`invoice_items`, so a bill rung up at
 * another counter was never audited and a store it could not reach still reported a
 * clean book. The door names the window and the store's state; the store answers.
 */

const WINDOW = { start: "2026-10-01", end: "2026-10-31" };

function serverReport(overrides: Record<string, any> = {}) {
  return {
    generated_at: "2026-11-01T09:00:00+05:30",
    period: { start_date: WINDOW.start, end_date: WINDOW.end },
    total_invoices_audited: 2,
    clean_invoices_count: 1,
    anomalies_count: 2,
    financial_summary: {
      total_taxable: 1100,
      total_cgst: 99,
      total_sgst: 99,
      total_igst: 0,
      total_cess: 0,
      total_tax: 198,
      total_round_off: 0,
      total_grand: 1298,
    },
    anomalies: [
      {
        invoice_id: "41",
        invoice_number: "INV-ERR-001",
        invoice_date: "2026-10-15",
        anomaly_type: "MISSING_HSN",
        severity: "warning",
        description: "Item 'Test Tablet' has missing or incomplete HSN/SAC code ('')",
      },
      {
        invoice_id: "41",
        invoice_number: "INV-ERR-001",
        invoice_date: "2026-10-15",
        anomaly_type: "TOTAL_MISMATCH",
        severity: "error",
        description: "Sum of lines (₹118) + round-off (₹0) differs from grand total (₹150)",
        expected: 118,
        actual: 150,
      },
    ],
    ...overrides,
  };
}

function stubStore(options: { body?: Record<string, any>; status?: number; message?: string } = {}) {
  const calls: Array<{ path: string; query: Record<string, string> }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: any) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const parsed = new URL(url, "http://localhost");
      calls.push({ path: parsed.pathname, query: Object.fromEntries(parsed.searchParams.entries()) });
      const status = options.status ?? 200;
      return {
        ok: status < 400,
        status,
        json: async () => (status >= 400 ? { message: options.message ?? "Refused." } : (options.body ?? serverReport())),
      };
    })
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("TaxReconciliationService & Statutory GST Diagnostics", () => {
  it("correctly validates Indian GSTIN Luhn Mod-36 checksums", () => {
    expect(validateGstinChecksum("27AAPFU0939F1ZV").valid).toBe(true);
    expect(validateGstinChecksum("32AABCA1234F1ZI").valid).toBe(true);

    expect(validateGstinChecksum("32AABCA1234F1Z").valid).toBe(false);

    const tampered = "32AABCA1234F1Z9";
    const res = validateGstinChecksum(tampered);
    expect(res.valid).toBe(false);
    expect(res.reason).toContain("Checksum digit mismatch");
  });

  it("asks the store to audit the window and renders its findings", async () => {
    const find = vi.spyOn(sqliteStorage, "findAll").mockResolvedValue([]);
    const calls = stubStore();

    const report = await taxReconciliationService.runAudit(WINDOW.start, WINDOW.end, "32");

    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe("/api/reports/tax-reconciliation");
    expect(calls[0].query).toMatchObject({
      start_date: WINDOW.start,
      end_date: WINDOW.end,
      store_state_code: "32",
    });

    expect(report.total_invoices_audited).toBe(2);
    expect(report.clean_invoices_count).toBe(1);
    expect(report.anomalies_count).toBe(2);
    expect(report.period).toEqual({ startDate: WINDOW.start, endDate: WINDOW.end });
    expect(report.financial_summary.total_tax).toBe(198);
    const types = report.anomalies.map((a) => a.anomaly_type);
    expect(types).toContain("MISSING_HSN");
    expect(types).toContain("TOTAL_MISMATCH");
    expect(report.anomalies[1]).toMatchObject({ expected: 118, actual: 150, severity: "error" });

    // The audit is over the store's book, never this machine's copies of it.
    expect(find).not.toHaveBeenCalledWith("invoices");
    expect(find).not.toHaveBeenCalledWith("invoice_items");
  });

  it("shows a clean store as clean", async () => {
    stubStore({
      body: serverReport({
        total_invoices_audited: 1,
        clean_invoices_count: 1,
        anomalies_count: 0,
        anomalies: [],
      }),
    });

    const report = await taxReconciliationService.runAudit(WINDOW.start, WINDOW.end, "32");

    expect(report.anomalies_count).toBe(0);
    expect(report.anomalies).toHaveLength(0);
    expect(report.clean_invoices_count).toBe(1);
  });

  it("fails the audit when the store will not answer instead of claiming a clean book", async () => {
    stubStore({ status: 503, message: "The audit desk is closed." });

    await expect(taxReconciliationService.runAudit(WINDOW.start, WINDOW.end, "32")).rejects.toThrow(
      /audit desk is closed/i
    );
  });
});
