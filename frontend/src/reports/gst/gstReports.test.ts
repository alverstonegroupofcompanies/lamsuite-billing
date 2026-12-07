import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gstr1SummaryReport } from "./gstr1-summary";
import { hsnSummaryReport } from "./hsn-summary";
import { gstr3bSummaryReport } from "./gstr-3b-summary";
import { gstr2ItcReport } from "./gstr-2-itc";
import { gstSlabReport } from "./gst-slab-report";

function stubDoor(body: Record<string, any>, status = 200) {
  const calls: Array<{ path: string; query: Record<string, string> }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: any) => {
      const url = new URL(String(input), "http://localhost");
      calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams.entries()) });
      return {
        ok: status < 400,
        status,
        json: async () => body,
      };
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GST reports read from /api/till-reports/{key}", () => {
  it("forwards window and report-specific filters for all 5 GST reports", async () => {
    const calls = stubDoor({
      success: true,
      rows: [{ id: "1" }],
      total_count: 1,
      summary: {},
      page: 1,
      page_size: 50,
      total_pages: 1,
    });

    await gstr1SummaryReport.runQuery({
      filters: { date_range: { startDate: "2026-10-01", endDate: "2026-10-31" }, section: "b2b" },
    });
    await hsnSummaryReport.runQuery({
      filters: { date_range: { startDate: "2026-10-01", endDate: "2026-10-31" } },
    });
    await gstr3bSummaryReport.runQuery({
      filters: { date_range: { startDate: "2026-10-01", endDate: "2026-10-31" } },
    });
    await gstr2ItcReport.runQuery({
      filters: { date_range: { startDate: "2026-10-01", endDate: "2026-10-31" }, itcStatus: "eligible" },
    });
    await gstSlabReport.runQuery({
      filters: { date_range: { startDate: "2026-10-01", endDate: "2026-10-31" } },
    });

    expect(calls.map((c) => c.path)).toEqual([
      "/api/till-reports/gstr1-summary",
      "/api/till-reports/hsn-summary",
      "/api/till-reports/gstr-3b-summary",
      "/api/till-reports/gstr-2-itc",
      "/api/till-reports/gst-slab-report",
    ]);
    expect(calls[0].query.section).toBe("b2b");
    expect(calls[3].query.itc_eligibility).toBe("eligible");
  });

  it("none of the 5 GST reports reference sqliteStorage or salesMetrics", () => {
    for (const rel of [
      "src/reports/gst/gstr1-summary/index.ts",
      "src/reports/gst/hsn-summary/index.ts",
      "src/reports/gst/gstr-3b-summary/index.ts",
      "src/reports/gst/gstr-2-itc/index.ts",
      "src/reports/gst/gst-slab-report/index.ts",
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src).not.toContain("sqliteStorage");
      expect(src).not.toContain("salesMetrics");
    }
  });
});
