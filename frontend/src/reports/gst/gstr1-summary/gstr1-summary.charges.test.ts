import { afterEach, describe, it, expect, vi } from "vitest";
import { gstr1SummaryReport } from "./index";

describe("GSTR-1 summary with income ledgers (EXP-02)", () => {
  it("asks the server gstr1-summary door with section filter and returns its charge rows", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: any) => {
        calls.push(String(input));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            rows: [
              { section: "B2CS", invoice_number: "INV-3001", taxable_value: 1100, gst_rate: 18 },
              { section: "B2CS", invoice_number: "INV-3001 (Charge)", taxable_value: 100, gst_rate: 18 },
            ],
            total_count: 2,
            summary: { taxable_value: 1200 },
            page: 1,
            page_size: 50,
            total_pages: 1,
          }),
        };
      }),
    );

    const res = await gstr1SummaryReport.runQuery({
      filters: { date_range: { startDate: "2026-10-10", endDate: "2026-10-10" }, section: "b2c_small" },
    } as any);

    expect(calls[0]).toContain("/api/till-reports/gstr1-summary");
    expect(calls[0]).toContain("section=b2c_small");
    expect(res.rows).toHaveLength(2);
    expect(res.summary.taxable_value).toBe(1200);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });
});
